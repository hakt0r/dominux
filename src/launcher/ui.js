import { FD, waitFd } from 'rt:os'
import { apply_script, launcher_document } from './document.js'
import { perform as perform_exec } from './exec.js'
import { create_object } from './model.js'
import { resolve_browse } from './scope.js'
import { key_event } from './keys.js'
import { window_height } from './view.js'
import { as_false, as_true, noop, the_error, the_null } from '../async.js'
import { sleep as default_sleep } from '../tray/sleep.js'
import { metrics_of } from './metrics.js'
const WIDTH = metrics_of(1000).width
const READ_EVENTS = FD.READABLE | FD.HANGUP | FD.ERROR
const idle = (surface, sleep) => typeof surface.wait === 'function' ? surface.wait() : sleep(0)
const wait_popup = async (handle, sleep) => {
  if (typeof handle.wait === 'function') return handle.wait()
  if (typeof handle.event_fd === 'function' || typeof handle.fd === 'function') {
    const read = typeof handle.event_fd === 'function' ? handle.event_fd : handle.fd
    const fd = Number(await Promise.resolve().then(read).catch(the_error))
    if (Number.isInteger(fd) && fd >= 0) {
      const revents = await waitFd(fd, READ_EVENTS).catch(the_error)
      return !(revents instanceof Error) && Number(revents) >= 0
    }
  }
  await sleep(0)
  return false
}
const chain_list = (result) => {
  if (result === null || result === undefined || typeof result === 'boolean' || result instanceof Error) return []
  const raw = Array.isArray(result)
    ? result
    : Array.isArray(result.objects)
    ? result.objects
    : result.object !== undefined && result.object !== null
    ? [result.object]
    : result.id !== undefined
    ? [result]
    : []
  return raw.map(create_object).filter((entry) => entry !== null)
}
const browse_into = async (target, effect, resolve) => {
  const scoped = await Promise.resolve().then(() => resolve(effect)).catch(the_null)
  return scoped === null ? false : target.enter_scope(scoped)
}
const perform_effect = (effect, config) => perform_exec(effect, { terminal: config.terminal })
export const run_surface = async (
  {
    command,
    surface,
    painter,
    config = {},
    perform = (effect) => perform_effect(effect, config),
    browse = (effect) => resolve_browse(effect),
    configure = null,
    operate = null,
    save = as_true,
    should_stop = () => false,
    sleep = default_sleep,
  } = {},
) => {
  let open = true
  const draw = async (options = {}) => {
    await surface.present(painter.paint(command.view()), options)
  }
  const shutdown = () => {
    open = false
  }
  const apply = async (event) => {
    const outcome = command.key(event)
    if (outcome.effect === null) {
      if (outcome.changed) await draw()
      return
    }
    if (outcome.effect.type === 'browse') {
      if (await browse_into(command, outcome.effect, browse)) await draw()
      return
    }
    if (outcome.effect.type === 'settings') {
      if (configure !== null) await Promise.resolve().then(() => configure(outcome.effect.config)).catch(the_null)
      await save()
      await draw()
      return
    }
    if (outcome.effect.type === 'control') {
      const opened = outcome.effect.command === 'settings' && typeof command.open_settings === 'function' &&
        command.open_settings()
      if (opened) {
        await draw()
        return
      }
      await save()
      shutdown()
      if (operate !== null) {
        await Promise.resolve().then(() => operate(outcome.effect.command, outcome.effect)).catch(noop)
      }
      return
    }
    if (outcome.effect.type !== 'run') shutdown()
    if (outcome.effect.type !== 'run') return
    await save()
    const result = await perform(outcome.effect)
    const chained = chain_list(result)
    if (chained.length > 0) {
      command.focus_objects(chained)
      await draw()
      return
    }
    shutdown()
  }
  await draw({ map: true })
  while (open && !should_stop()) {
    const messages = await surface.pump()
    if (messages.length === 0) {
      await idle(surface, sleep)
      continue
    }
    for (const message of messages) {
      if (message.type === 'key') {
        const event = key_event(message)
        if (event !== null) await apply(event)
      } else if (message.type === 12 || message.type === 0) await draw()
      if (!open) break
    }
  }
  return true
}
const close_popup = async (handle) => {
  if (typeof handle.grab === 'function') await Promise.resolve().then(() => handle.grab(false)).catch(noop)
  await handle.close()
}
export const run_ui = async (
  {
    command,
    config = {},
    popup = null,
    refresh = null,
    refresh_initial = false,
    perform = (effect) => perform_effect(effect, config),
    browse = (effect) => resolve_browse(effect),
    configure = null,
    operate = null,
    save = as_true,
    should_stop = () => false,
    sleep = default_sleep,
  } = {},
) => {
  const opener = popup ?? (await import('../tray/popup.js')).create_popup(), first = command.view()
  const handle = await opener.open({
    document: launcher_document(first),
    x: -1,
    y: -1,
    width: WIDTH,
    height: window_height(config.maxRows),
  })
  if (handle === null) return false
  const grabbed = typeof handle.grab === 'function'
    ? await Promise.resolve().then(() => handle.grab(true)).catch(as_false)
    : true
  if (grabbed === false) {
    await close_popup(handle)
    return false
  }
  let closed = false, current = command, dirty = false
  const shutdown = async () => {
    if (closed) return
    closed = true
    await close_popup(handle)
  }
  const push = async () => {
    const view = current.view()
    if (await handle.eval(apply_script(view)) === false) await handle.update(launcher_document(view))
  }
  const flush = async () => {
    if (!dirty) return
    dirty = false
    await push()
  }
  const refresh_now = async () => {
    if (refresh === null || closed) return
    const next = await Promise.resolve().then(refresh).catch(the_null)
    if (next === null || closed) return
    if (typeof current.inherit === 'function' && typeof next.source === 'function') current.inherit(next.source())
    else current = next
    dirty = false
    await push()
  }
  if (refresh_initial) Promise.resolve().then(refresh_now).catch(noop)
  const apply = async (event) => {
    const outcome = current.key(event)
    if (outcome.effect === null) {
      if (outcome.changed) dirty = true
      return false
    }
    if (outcome.effect.type === 'browse') {
      if (await browse_into(current, outcome.effect, browse)) {
        dirty = true
        await flush()
      }
      return false
    }
    if (outcome.effect.type === 'settings') {
      if (configure !== null) await Promise.resolve().then(() => configure(outcome.effect.config)).catch(the_null)
      await save()
      dirty = true
      await flush()
      return false
    }
    if (outcome.effect.type === 'control') {
      const opened = outcome.effect.command === 'settings' && typeof current.open_settings === 'function' &&
        current.open_settings()
      if (opened) {
        dirty = true
        await flush()
        return false
      }
      await save()
      await shutdown()
      if (operate !== null) {
        await Promise.resolve().then(() => operate(outcome.effect.command, outcome.effect)).catch(noop)
      }
      return true
    }
    if (outcome.effect.type === 'run') {
      await save()
      const result = await perform(outcome.effect)
      const chained = chain_list(result)
      if (chained.length > 0) {
        current.focus_objects(chained)
        dirty = true
        await flush()
        return false
      }
      await shutdown()
      return true
    }
    await shutdown()
    return true
  }
  const effect_event = (event) => event.type === 'run' || event.type === 'dismiss' || event.type === 'toggle'
  while (!should_stop() && (await handle.alive())) {
    const message = await handle.poll()
    if (message === null) {
      await flush()
      await wait_popup(handle, sleep)
      continue
    }
    if (message.type === 'key') {
      const event = key_event(message)
      if (event === null) continue
      if (effect_event(event)) await flush()
      if (await apply(event)) return true
      continue
    }
    if (message.type === 'select') {
      if (await apply({ type: 'select', index: Number(message.index) || 0 })) return true
      continue
    }
    if (message.type === 'run') {
      await flush()
      if (await apply({ type: 'run' })) return true
      continue
    }
    if (message.type === 'dismiss') break
  }
  await shutdown()
  return true
}
