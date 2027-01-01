import { ready_path, socket_path } from './settings.js'
import { as_false, attempt } from '../async.js'
export const ready_paths = (entry, roots) => {
  const ready = entry.definition.ready
  if (ready === 'socket') return (entry.definition.sockets ?? []).map((socket) => socket_path(socket, roots))
  if (typeof ready === 'string' && ready.startsWith('path:')) return [ready_path(ready, roots)]
  return []
}
export const ready_name = (definition) => {
  if (
    typeof definition.ready === 'string' && definition.ready.startsWith('dbus-name:') && definition.ready.length > 10
  ) {
    return definition.ready.slice('dbus-name:'.length)
  }
  return definition.readyName ?? null
}
export const probe_ready = async (entry, { probe, roots }) => {
  const ready = entry.definition.ready
  if (ready === 'immediate' || ready === 'notify') return true
  if (ready === 'socket') {
    const results = await Promise.all(ready_paths(entry, roots).map((path) => probe.socket(path).catch(as_false)))
    return results.every((value) => value === true)
  }
  if (typeof ready === 'string' && ready.startsWith('path:')) {
    const results = await Promise.all(ready_paths(entry, roots).map((path) => probe.exists(path).catch(as_false)))
    return results.every((value) => value === true)
  }
  if (ready === 'dbus-name' || (typeof ready === 'string' && ready.startsWith('dbus-name:'))) {
    const name = ready_name(entry.definition)
    return name !== null && probe.dbus_name(name, entry.definition.readyBus).catch(as_false)
  }
  return false
}
const wait_probe_ready = (entry, { probe, roots, clock }) =>
  new Promise((resolve) => {
    let finished = false
    let timeout_timer = null
    let cancel_watch = null
    const timeout_at = clock.now() + Math.round(entry.definition.readyTimeoutSec * 1000)
    const finish = (result) => {
      if (finished) return
      finished = true
      if (timeout_timer !== null) clock.clearTimeout(timeout_timer)
      if (typeof cancel_watch === 'function') {
        const cancel = cancel_watch
        cancel_watch = null
        attempt(() => cancel())
      }
      entry.cancel_ready = null
      resolve(result)
    }
    entry.cancel_ready = (result) => finish(result ?? { status: 'stopped' })
    const check = async () => {
      if (finished) return null
      const ready = await probe_ready(entry, { probe, roots }).catch(as_false)
      if (finished) return null
      if (ready === true) return finish({ status: 'ready' })
      if (clock.now() >= timeout_at) return finish({ status: 'timeout' })
      return null
    }
    timeout_timer = clock.setTimeout(() => finish({ status: 'timeout' }), Math.round(entry.definition.readyTimeoutSec * 1000))
    const watch = typeof probe.watch === 'function'
      ? probe.watch(entry, {
        roots,
        paths: ready_paths(entry, roots),
        name: ready_name(entry.definition),
        bus: entry.definition.readyBus,
        onChange: () => {
          check()
        },
      })
      : null
    const watched = Promise.resolve().then(() => watch).then((cancel) => {
      if (typeof cancel === 'function') {
        if (finished) {
          attempt(() => cancel())
          return
        }
        cancel_watch = cancel
      }
      return check()
    }, as_false)
    void watched
  })
const wait_notify_ready = (entry, { clock }) => {
  if (entry.notify_ready === true) return Promise.resolve({ status: 'ready' })
  return new Promise((resolve) => {
    let finished = false
    const finish = (result) => {
      if (finished) return
      finished = true
      clock.clearTimeout(timer)
      entry.cancel_ready = null
      entry.ready_resolve = null
      resolve(result)
    }
    const timer = clock.setTimeout(
      () => finish({ status: 'timeout' }),
      Math.round(entry.definition.readyTimeoutSec * 1000),
    )
    entry.cancel_ready = (result) => finish(result ?? { status: 'stopped' })
    entry.ready_resolve = (fields) => {
      if (fields.READY === '1') finish({ status: 'ready' })
    }
  })
}
export const wait_until_ready = (entry, context) =>
  entry.definition.ready === 'notify' ? wait_notify_ready(entry, context) : wait_probe_ready(entry, context)
