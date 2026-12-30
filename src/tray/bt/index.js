import { noop, the_error } from '../../async.js'
import { create_refresher } from '../provider.js'
import { sleep } from '../sleep.js'
import { system_bus } from '../system-bus.js'
import { create_agent } from './agent.js'
import { create_backend } from './backend.js'
import { error_text } from './error.js'
import { create_pairer } from './pairing.js'
import { element_of, ICON_GLYPH, menu_of } from './menu.js'
const TITLE = 'Bluetooth'
const INTERVAL = 1000
const PUMP_MS = 250
const PROMPT_WAIT_MS = 2000
const RECONNECT_MS = 5000
const DEVICE_ACTION = /^device:([0-9a-f:]{17}):(connect|disconnect|pair|trust|remove|rename)$/i
const MORE_ACTION = /^bt:more:([0-9a-f:]{17})$/i
const PAIR_INTENT = /^device:pair:([0-9a-f:]{17})$/i
const named = (name, detail) => Object.assign(new Error(detail || name), { name })
const address_of = (match) => match[1].toUpperCase()
export const create_bt = (options = {}) => {
  const interval = options.interval ?? INTERVAL
  const prompt_wait_ms = options.prompt_wait_ms ?? PROMPT_WAIT_MS
  const connect = options.connect ?? system_bus
  const clock = options.now ?? Date.now
  const owns_bus = options.bus === undefined || options.bus === null
  let bus = options.bus ?? null
  let backend = null
  let agent = null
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
  const mark_dirty = () => {
    dirty = true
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
    if (pairer !== null) pairer.prompted(prompt)
  }
  const pump_loop = () => {
    if (!owns_bus) return false
    if (pumping) return true
    if (bus === null || bus.connected === false) return false
    pumping = true
    const tick = async () => {
      if (bus === null || bus.connected === false) {
        pumping = false
        return
      }
      await bus.pump({ timeout: PUMP_MS }).catch(noop)
      if (pumping) Promise.resolve().then(tick).catch(noop)
    }
    Promise.resolve().then(tick).catch(noop)
    return true
  }
  const pump_bus = async () => {
    if (pump_loop()) return
    if (bus !== null) await Promise.resolve().then(() => bus.pump()).catch(the_error)
  }
  const register_agent = async () => {
    if (agent !== null) return true
    agent = create_agent({ bus, on_prompt })
    return agent.register()
  }
  const begin = async (now) => {
    if (bus === null) {
      const link = await Promise.resolve().then(connect).catch(the_error)
      if (link instanceof Error) {
        last_error = error_text(link)
        reconnect_at = now + RECONNECT_MS
        return link
      }
      bus = link
    }
    if (backend === null) {
      backend = create_backend({ bus, now: clock, on_change: mark_dirty })
      pairer = create_pairer({ backend, now: clock, on_change: mark_dirty })
    }
    const ready = await backend.start()
    if (ready instanceof Error) {
      last_error = error_text(ready)
      reconnect_at = now + RECONNECT_MS
      return ready
    }
    started = true
    last_error = ''
    const registered = await register_agent()
    if (registered instanceof Error) last_error = `pairing: ${error_text(registered)}`
    pump_loop()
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
  const progress_of = (address) => {
    const job = pairer === null ? null : pairer.status(address)
    if (job === null) return ''
    return job.state === 'failed' ? `failed: ${error_text(job.error)}` : job.state
  }
  const state = () => ({
    available: started,
    adapter: backend === null ? null : backend.adapter(),
    devices: backend === null ? [] : backend.devices(),
    dialog,
    error: last_error,
    best: backend === null ? null : backend.best_known(),
    context,
    known_open,
    progress: progress_of,
  })
  const pair_intent = async (address) => {
    context = ''
    if (pairer === null) return named('org.bluez.Error.DoesNotExist', 'no Bluetooth backend')
    const job = pairer.start(address)
    if (job instanceof Error) return job
    await Promise.race([job.first.promise, sleep(prompt_wait_ms)])
    return undefined
  }
  const dismiss = async () => {
    context = ''
    const rejected = agent !== null && agent.reject('Cancelled')
    if (!rejected) dialog = null
    if (backend !== null && backend.adapter()?.discovering === true) return backend.stop_discovery()
    return undefined
  }
  const submit_pair = async (fields) => {
    if (agent === null) return named('org.bluez.Error.Failed', 'no pairing agent')
    const name = dialog === null ? 'pin' : dialog.name
    const value = fields[name] ?? Object.values(fields)[0] ?? ''
    return agent.answer(value) ? undefined : named('org.bluez.Error.Rejected', 'invalid response')
  }
  const submit_rename = async (fields) => {
    if (dialog === null || dialog.source !== 'ui') return undefined
    const alias = String(fields.alias ?? '').trim()
    if (alias === '') return undefined
    const address = dialog.address
    dialog = null
    return backend.set_alias(address, alias)
  }
  const open_rename = (address) => {
    const device = backend.device(address)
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
    return undefined
  }
  const connect_best = () => {
    const best = backend.best_known()
    return best === null ? named('org.bluez.Error.DoesNotExist', 'no known device') : pair_intent(best.address)
  }
  const device_action = async (verb, address) => {
    if (verb === 'connect' || verb === 'pair') return pair_intent(address)
    if (verb === 'rename') return open_rename(address)
    if (verb === 'trust') {
      const device = backend.device(address)
      if (device === null) return named('org.bluez.Error.DoesNotExist', `unknown device ${address}`)
      return backend.set_trusted(address, !device.trusted)
    }
    if (verb === 'remove') {
      pairer.forget(address)
      return backend.remove_device(address)
    }
    pairer.forget(address)
    return backend.disconnect(address)
  }
  const apply = async (text, fields) => {
    if (text === 'nav:back') return dismiss()
    if (text === 'bt:pair-submit') return submit_pair(fields)
    if (text === 'bt:rename-submit') return submit_rename(fields)
    if (text === 'bt:dialog-close') {
      dialog = null
      return undefined
    }
    if (text === 'bt:back') {
      context = ''
      return undefined
    }
    if (text === 'bt:known') {
      known_open = !known_open
      return undefined
    }
    const more = text.match(MORE_ACTION)
    if (more !== null) {
      const address = address_of(more)
      context = context === address ? '' : address
      return undefined
    }
    if (text === 'power:on') return backend.power(true, { pairable: true })
    if (text === 'power:off') return backend.power(false)
    if (text === 'discoverable:on') return backend.set_discoverable(true)
    if (text === 'discoverable:off') return backend.set_discoverable(false)
    if (text === 'scan:start') return backend.start_discovery()
    if (text === 'scan:stop') return backend.stop_discovery()
    if (text === 'connect:best') return connect_best()
    if (text === 'connect:all') {
      return Promise.all(
        backend.devices().filter((device) => device.paired && !device.connected).map((device) =>
          pair_intent(device.address)
        ),
      )
    }
    const intent = text.match(PAIR_INTENT)
    if (intent !== null) return pair_intent(address_of(intent))
    const match = text.match(DEVICE_ACTION)
    return match === null ? null : device_action(match[2], address_of(match))
  }
  const act = async (action, fields = {}) => {
    await ensure(clock())
    if (backend === null) return false
    const result = await apply(String(action ?? ''), fields ?? {})
    if (result !== null && result !== undefined) {
      last_error = result instanceof Error ? error_text(result) : ''
    }
    return result !== null
  }
  const load = async (now) => {
    await ensure(now)
    await pump_bus()
    if (backend !== null) {
      backend.tick(now)
      pairer.tick(now)
      if (context !== '' && backend.device(context) === null) context = ''
    }
    return true
  }
  const refresh = create_refresher({
    interval,
    due: () => dirty,
    run: (now) => {
      dirty = false
      return load(now)
    },
  })
  return Object.freeze({
    id: 'bt',
    title: TITLE,
    icon: ICON_GLYPH,
    interval,
    refresh,
    element: () => element_of(state()),
    menu: () => menu_of(state()),
    act,
  })
}
