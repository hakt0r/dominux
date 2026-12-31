import { noop, the_error } from '../../async.js'
import { create_change_signal } from '../provider.js'
import { sleep } from '../sleep.js'
import { system_bus } from '../system-bus.js'
import { create_agent } from './agent.js'
import { create_backend } from './backend.js'
import { compare_devices } from './device.js'
import { error_text } from './error.js'
import { create_pairer } from './pairing.js'
import { element_of, ICON_GLYPH, menu_of } from './menu.js'
const TITLE = 'Bluetooth'
const INTERVAL = 1000
const PUMP_MS = 2000
const RECONNECT_MS = 5000
const AGENT_RETRY_MS = 1000
const AGENT_RETRY_MAX_MS = 10000
const UI_WAIT_MS = 50
const agent_retry_delay = (attempt) =>
  Math.min(AGENT_RETRY_MS * Math.pow(2, Math.max(0, attempt - 1)), AGENT_RETRY_MAX_MS)
const drain_microtasks = async (count = 8) => {
  for (let turn = 0; turn < count; turn += 1) await Promise.resolve()
}
const with_deadline = (promise, ms) => new Promise((resolve) => {
  let settled = false
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    resolve(undefined)
  }, ms)
  const done = (value) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    resolve(value)
  }
  Promise.resolve(promise).then(done, done)
})
const DEVICE_ACTION = /^device:([0-9a-f:]{17}):(connect|disconnect|pair|trust|remove|rename)$/i
const MORE_ACTION = /^bt:more:([0-9a-f:]{17})$/i
const PAIR_INTENT = /^device:pair:([0-9a-f:]{17})$/i
const named = (name, detail) => Object.assign(new Error(detail || name), { name })
const address_of = (match) => match[1].toUpperCase()
const same_desired = (left, right) => JSON.stringify(left) === JSON.stringify(right)
export const create_bt = (options = {}) => {
  const interval = options.interval ?? INTERVAL
  const connect = options.connect ?? system_bus
  const clock = options.now ?? Date.now
  const owns_bus = options.bus === undefined || options.bus === null
  let bus = options.bus ?? null
  let backend = null
  let agent = null
  let agent_ready = false
  let agent_attempt = null
  let agent_retry_at = 0
  let agent_failures = 0
  let pairer = null
  let dialog = null
  let started = false
  let starting = null
  let last_error = ''
  let reconnect_at = 0
  let context = ''
  let known_open = false
  let dirty = false
  let pumping = false
  let pump_pending = null
  let updated_at = null
  let running = null
  let queued = null
  const pending = new Map()
  const signal = create_change_signal()
  const notify = () => {
    signal.notify()
  }
  const mark_dirty = () => {
    dirty = true
    signal.notify()
  }
  const finish_error = (error) => {
    last_error = error_text(error)
    mark_dirty()
    return false
  }
  const on_prompt = (prompt) => {
    if (prompt === null) {
      if (dialog !== null && dialog.source === 'agent') {
        dialog = null
        mark_dirty()
      }
      return
    }
    dialog = { ...prompt, source: 'agent' }
    mark_dirty()
  }
  const pump_loop = () => {
    if (!owns_bus) return false
    if (pumping) return true
    if (bus === null || bus.connected === false) return false
    pumping = true
    let instant = 0
    const tick = async () => {
      if (bus === null || bus.connected === false) {
        pumping = false
        return
      }
      const at = Date.now()
      const count = await bus.pump({ timeout: PUMP_MS }).catch(() => 0)
      if (pumping === false) return
      if (bus === null || bus.connected === false) {
        pumping = false
        return
      }
      if (count === 0 && Date.now() - at < 1) {
        instant += 1
        if (instant >= 2) {
          pumping = false
          return
        }
      } else {
        instant = 0
      }
      if (pumping) Promise.resolve().then(tick).catch(noop)
    }
    Promise.resolve().then(tick).catch(noop)
    return true
  }
  const pump_bus = () => {
    if (pump_loop()) return
    if (bus === null || pump_pending !== null) return
    if (owns_bus && bus.connected === false) return
    let task
    try {
      task = Promise.resolve(bus.pump())
    } catch {
      return
    }
    pump_pending = task
    const clear = () => {
      if (pump_pending === task) pump_pending = null
    }
    task.then(clear, clear)
  }
  const set_error = (detail) => {
    if (last_error === detail) return false
    last_error = detail
    signal.notify()
    return true
  }
  const kick_agent = (now) => {
    if (agent_ready || agent_attempt !== null || bus === null) return false
    if (bus.connected === false) return false
    if (now < agent_retry_at) return false
    if (agent === null) agent = create_agent({ bus, on_prompt })
    const token = {}
    agent_attempt = token
    const run = async () => {
      let result
      try {
        result = await agent.register()
      } catch (error) {
        result = error instanceof Error ? error : new Error(String(error))
      }
      if (agent_attempt === token) agent_attempt = null
      if (result instanceof Error) {
        agent_failures += 1
        agent_retry_at = clock() + agent_retry_delay(agent_failures)
        set_error(`pairing: ${error_text(result)}`)
        return result
      }
      agent_ready = true
      agent_failures = 0
      agent_retry_at = 0
      if (last_error.startsWith('pairing: ')) set_error('')
      return true
    }
    run()
    return true
  }
  const begin = async (now) => {
    if (bus === null) {
      const link = await Promise.resolve().then(connect).catch(the_error)
      if (link instanceof Error) {
        set_error(error_text(link))
        reconnect_at = now + RECONNECT_MS
        return link
      }
      bus = link
    }
    if (backend === null) {
      backend = create_backend({ bus, now: clock, on_change: mark_dirty })
      pairer = create_pairer({ backend, now: clock, on_change: on_pairer_change })
    }
    const ready = await backend.start()
    if (ready instanceof Error) {
      set_error(error_text(ready))
      reconnect_at = now + RECONNECT_MS
      return ready
    }
    started = true
    if (last_error !== '') set_error('')
    else signal.notify()
    kick_agent(now)
    pump_loop()
    // Let immediate/builtin replies settle without ever awaiting the agent
    // registration or a slow system bus on the refresh path.
    await drain_microtasks(8)
    return true
  }
  const ensure = async (now) => {
    if (started) return backend
    if (now < reconnect_at) return backend
    if (starting !== null) return starting
    starting = begin(now).catch(the_error)
    const result = await starting
    starting = null
    return result
  }
  const link_target = (address) => `device:${String(address ?? '').toUpperCase()}:connect`
  const pending_lookup = (kind, address = null) => {
    if (address === null || address === undefined) return pending.get(kind) ?? null
    const key = String(address).toUpperCase()
    for (const entry of pending.values()) {
      if (entry.address !== key) continue
      if (kind === null || entry.kind === kind) return entry
    }
    return null
  }
  const clear_pending = (target) => {
    if (!pending.delete(target)) return false
    mark_dirty()
    return true
  }
  const clear_link_pending = (address) => clear_pending(link_target(address))
  const adapter_view = () => {
    const base = backend === null ? null : backend.adapter()
    if (base === null) return null
    const power = pending.get('power') ?? null
    const discoverable = pending.get('discoverable') ?? null
    const scan = pending.get('scan') ?? null
    const powered = power === null ? base.powered : power.desired.powered
    const discovering = powered === false
      ? false
      : scan === null
      ? base.discovering
      : scan.desired.discovering
    const visible = discoverable === null ? base.discoverable : discoverable.desired.discoverable
    if (
      powered === base.powered && discovering === base.discovering && visible === base.discoverable
    ) return base
    return { ...base, powered, discovering, discoverable: visible }
  }
  const device_view = (device) => {
    let next = device
    for (const entry of pending.values()) {
      if (entry.address !== device.address) continue
      if (entry.kind === 'trust') next = { ...next, trusted: entry.desired.trusted }
      else if (entry.kind === 'rename') next = { ...next, name: entry.desired.alias, alias: entry.desired.alias }
    }
    return next
  }
  const devices_view = () => {
    if (backend === null) return []
    return backend.devices().map(device_view).sort(compare_devices)
  }
  const on_pairer_change = () => {
    if (pairer !== null) {
      for (const [target, entry] of [...pending]) {
        if (entry.kind !== 'connect') continue
        const job = pairer.status(entry.address)
        if (job === null) {
          pending.delete(target)
          continue
        }
        if (job.done === true) {
          pending.delete(target)
          if (job.state === 'failed') last_error = error_text(job.error)
          else if (job.state === 'connected') last_error = ''
          continue
        }
        const detail = job.state === 'connecting' ? 'connecting' : job.state === 'pairing' ? 'pairing' : entry.detail
        if (entry.detail !== detail) entry.detail = detail
      }
    }
    dirty = true
    notify()
  }
  const progress_of = (address) => {
    const job = pairer === null ? null : pairer.status(address)
    if (job === null) return ''
    return job.state === 'failed' ? `failed: ${error_text(job.error)}` : job.state
  }
  const state = () => ({
    available: started,
    adapter: adapter_view(),
    devices: devices_view(),
    dialog,
    error: last_error,
    best: backend === null ? null : backend.best_known(),
    context,
    known_open,
    progress: progress_of,
    pending_entry: pending_lookup,
  })
  const run_operation = (options) => {
    const { target, kind, address = null, desired = {}, detail = '', task } = options
    const existing = pending.get(target)
    if (existing !== undefined && same_desired(existing.desired, desired)) return Promise.resolve(true)
    const entry = { target, kind, address, desired, detail }
    pending.set(target, entry)
    mark_dirty()
    const finish = (result) => {
      const latest = pending.get(target) === entry
      if (latest) pending.delete(target)
      if (latest) last_error = result instanceof Error ? error_text(result) : ''
      mark_dirty()
      return !(result instanceof Error)
    }
    const execution = () => {
      if (backend !== null && started === true) return Promise.resolve().then(() => task(backend))
      return Promise.resolve(ensure(clock())).then((ready) => {
        if (backend === null) {
          return ready instanceof Error ? ready : new Error('Bluetooth service unavailable')
        }
        return task(backend)
      })
    }
    return Promise.resolve().then(execution).then(
      (result) => finish(result instanceof Error ? result : null),
      (reason) => finish(reason instanceof Error ? reason : new Error(String(reason))),
    )
  }
  const pair_intent = (address) => {
    const had_context = context !== ''
    context = ''
    if (pairer === null) {
      return Promise.resolve(finish_error(named('org.bluez.Error.DoesNotExist', 'no Bluetooth backend')))
    }
    const key = String(address ?? '').toUpperCase()
    const target = link_target(key)
    if (pending.has(target)) {
      if (had_context) mark_dirty()
      return Promise.resolve(true)
    }
    const device = backend === null ? null : backend.device(key)
    if (device === null) {
      return Promise.resolve(finish_error(named('org.bluez.Error.DoesNotExist', `unknown device ${key}`)))
    }
    const detail = device.paired === true ? 'connecting' : 'pairing'
    const entry = { target, kind: 'connect', address: key, desired: { paired: true }, detail }
    pending.set(target, entry)
    mark_dirty()
    const job = pairer.start(key)
    if (job instanceof Error) {
      if (pending.get(target) === entry) pending.delete(target)
      return Promise.resolve(finish_error(job))
    }
    last_error = ''
    mark_dirty()
    return sleep(0).then(() => true)
  }
  const dismiss = () => {
    context = ''
    const rejected = agent !== null && agent.reject('Cancelled')
    if (!rejected) dialog = null
    if (backend !== null && backend.adapter()?.discovering === true) {
      try {
        const stopping = backend.stop_discovery()
        if (stopping !== null && stopping !== undefined && typeof stopping.catch === 'function') {
          stopping.catch(noop)
        }
      } catch {
        // Discovery stop runs in the background; dismissing must not wait for it.
      }
    }
    mark_dirty()
    return undefined
  }
  const submit_pair = (fields) => {
    if (agent === null) return named('org.bluez.Error.Failed', 'no pairing agent')
    const name = dialog === null ? 'pin' : dialog.name
    const value = fields[name] ?? Object.values(fields)[0] ?? ''
    return agent.answer(value) ? undefined : named('org.bluez.Error.Rejected', 'invalid response')
  }
  const submit_rename = (fields) => {
    if (dialog === null || dialog.source !== 'ui') return undefined
    const alias = String(fields.alias ?? '').trim()
    if (alias === '') return undefined
    const address = String(dialog.address ?? '').toUpperCase()
    dialog = null
    mark_dirty()
    return run_operation({
      target: `device:${address}:rename`,
      kind: 'rename',
      address,
      desired: { alias },
      detail: 'renaming…',
      task: (live) => live.set_alias(address, alias),
    })
  }
  const open_rename = (address) => {
    const device = backend === null ? null : backend.device(address)
    if (device === null) return named('org.bluez.Error.DoesNotExist', `unknown device ${address}`)
    dialog = {
      kind: 'input',
      name: 'alias',
      label: 'Rename device',
      detail: device.name,
      value: device.alias,
      submit: true,
      submit_label: 'Rename',
      action: 'bt:rename-submit',
      address: device.address,
      source: 'ui',
    }
    mark_dirty()
    return undefined
  }
  const connect_best = () => {
    const best = backend === null ? null : backend.best_known()
    return best === null ? named('org.bluez.Error.DoesNotExist', 'no known device') : pair_intent(best.address)
  }
  const trust_action = (address) => {
    const key = String(address).toUpperCase()
    const device = backend === null ? null : backend.device(key)
    if (device === null) return named('org.bluez.Error.DoesNotExist', `unknown device ${key}`)
    const desired = { trusted: !device.trusted }
    return run_operation({
      target: `device:${key}:trust`,
      kind: 'trust',
      address: key,
      desired,
      detail: 'updating…',
      task: (live) => live.set_trusted(key, desired.trusted),
    })
  }
  const remove_action = (address) => {
    const key = String(address).toUpperCase()
    const device = backend === null ? null : backend.device(key)
    if (device === null) return named('org.bluez.Error.DoesNotExist', `unknown device ${key}`)
    pairer?.forget(key)
    clear_link_pending(key)
    return run_operation({
      target: `device:${key}:remove`,
      kind: 'remove',
      address: key,
      desired: { remove: true },
      detail: 'removing…',
      task: (live) => live.remove_device(key),
    })
  }
  const disconnect_action = (address) => {
    const key = String(address).toUpperCase()
    const device = backend === null ? null : backend.device(key)
    if (device === null) return named('org.bluez.Error.DoesNotExist', `unknown device ${key}`)
    pairer?.forget(key)
    clear_link_pending(key)
    return run_operation({
      target: `device:${key}:disconnect`,
      kind: 'disconnect',
      address: key,
      desired: { connected: false },
      detail: 'disconnecting…',
      task: (live) => live.disconnect(key),
    })
  }
  const device_action = (verb, address) => {
    if (verb === 'connect' || verb === 'pair') return pair_intent(address)
    if (verb === 'rename') return open_rename(address)
    if (verb === 'trust') return trust_action(address)
    if (verb === 'remove') return remove_action(address)
    return disconnect_action(address)
  }
  const apply = (text, fields) => {
    if (text === 'nav:back') return dismiss()
    if (text === 'bt:pair-submit') return submit_pair(fields)
    if (text === 'bt:rename-submit') return submit_rename(fields)
    if (text === 'bt:dialog-close') {
      dialog = null
      mark_dirty()
      return undefined
    }
    if (text === 'bt:back') {
      context = ''
      mark_dirty()
      return undefined
    }
    if (text === 'bt:known') {
      known_open = !known_open
      mark_dirty()
      return undefined
    }
    const more = text.match(MORE_ACTION)
    if (more !== null) {
      const address = address_of(more)
      context = context === address ? '' : address
      mark_dirty()
      return undefined
    }
    if (text === 'power:on') {
      return run_operation({
        target: 'power',
        kind: 'power',
        desired: { powered: true },
        detail: 'starting…',
        task: (live) => live.power(true, { pairable: true }),
      })
    }
    if (text === 'power:off') {
      return run_operation({
        target: 'power',
        kind: 'power',
        desired: { powered: false },
        detail: 'stopping…',
        task: (live) => live.power(false),
      })
    }
    if (text === 'discoverable:on') {
      return run_operation({
        target: 'discoverable',
        kind: 'discoverable',
        desired: { discoverable: true },
        detail: 'updating…',
        task: (live) => live.set_discoverable(true),
      })
    }
    if (text === 'discoverable:off') {
      return run_operation({
        target: 'discoverable',
        kind: 'discoverable',
        desired: { discoverable: false },
        detail: 'updating…',
        task: (live) => live.set_discoverable(false),
      })
    }
    if (text === 'scan:start') {
      return run_operation({
        target: 'scan',
        kind: 'scan',
        desired: { discovering: true },
        detail: 'starting…',
        task: (live) => live.start_discovery(),
      })
    }
    if (text === 'scan:stop') {
      return run_operation({
        target: 'scan',
        kind: 'scan',
        desired: { discovering: false },
        detail: 'stopping…',
        task: (live) => live.stop_discovery(),
      })
    }
    if (text === 'connect:best') return connect_best()
    if (text === 'connect:all') {
      return Promise.all(
        devices_view().filter((device) => device.paired && !device.connected).map((device) =>
          pair_intent(device.address)
        ),
      ).then((results) => results.every((result) => result !== false))
    }
    const intent = text.match(PAIR_INTENT)
    if (intent !== null) return pair_intent(address_of(intent))
    const match = text.match(DEVICE_ACTION)
    return match === null ? null : device_action(match[2], address_of(match))
  }
  const to_bool = (result) => {
    if (result instanceof Error) return Promise.resolve(finish_error(result))
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      return Promise.resolve(result).then(
        (value) => {
          if (value instanceof Error) return finish_error(value)
          return value !== false
        },
        (reason) => finish_error(reason instanceof Error ? reason : new Error(String(reason))),
      )
    }
    if (result === null) return Promise.resolve(false)
    if (last_error !== '') {
      last_error = ''
      mark_dirty()
    }
    return Promise.resolve(true)
  }
  const act = (action, fields = {}) => {
    const text = String(action ?? '')
    const safe = fields ?? {}
    if (backend === null || started === false) {
      return Promise.resolve()
        .then(() => ensure(clock()))
        .then((ready) => {
          if (backend === null || started === false) {
            return ready instanceof Error ? finish_error(ready) : false
          }
          return to_bool(apply(text, safe))
        })
        .catch((error) => finish_error(error instanceof Error ? error : new Error(String(error))))
    }
    try {
      return to_bool(apply(text, safe))
    } catch (error) {
      return Promise.resolve(finish_error(error instanceof Error ? error : new Error(String(error))))
    }
  }
  const settle_ensure = async (task, force) => {
    let done = false
    let value
    Promise.resolve(task).then((result) => {
      done = true
      value = result
    }, (error) => {
      done = true
      value = error
    })
    await drain_microtasks(8)
    if (done) return value
    if (force) return undefined
    return with_deadline(task, UI_WAIT_MS)
  }
  const load = async (now, force = false) => {
    await settle_ensure(ensure(now), force)
    pump_bus()
    if (backend !== null) {
      backend.tick(now)
      if (pairer !== null) pairer.tick(now)
      if (context !== '' && backend.device(context) === null) context = ''
    }
    if (started) kick_agent(now)
    return true
  }
  const is_due = (now, force) =>
    force || dirty || updated_at === null || now - updated_at >= interval
  const launch = (now, force) => {
    updated_at = now
    return (async () => {
      dirty = false
      return load(now, force)
    })()
  }
  const track = (task) => {
    const settled = task.finally(() => {
      if (running === settled) running = null
    })
    running = settled
    return settled
  }
  const refresh = (now = Date.now(), force = false) => {
    if (!is_due(now, force)) return Promise.resolve(false)
    if (force) {
      // A forced menu-open refresh returns stale state if the periodic load is
      // still waiting on the bus; it never queues behind it forever.
      if (running !== null) return launch(now, true).catch(the_error)
      return track(launch(now, true))
    }
    if (running === null) return track(launch(now, false))
    if (queued === null) {
      const request = { now, force }
      request.promise = running.catch(noop).then(() => {
        queued = null
        return refresh(request.now, request.force)
      })
      queued = request
    } else {
      queued.now = Math.max(queued.now, now)
      queued.force = queued.force || force
    }
    return queued.promise
  }
  return Object.freeze({
    id: 'bt',
    title: TITLE,
    icon: ICON_GLYPH,
    interval,
    refresh,
    element: () => element_of(state()),
    menu: () => menu_of(state()),
    act,
    on_change: signal.on_change,
  })
}
