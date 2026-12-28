import { create_watcher } from './sni/index.js'
import { EMPTY_NOTIFY, item_record, notify_of } from './records.js'
import { create_service_backend } from './service-client.js'

export { icon_hash } from './records.js'

export const MODES = Object.freeze(['embedded', 'service', 'disconnected'])

const the_error = (error) => error
const the_noop = () => {}
const the_false = () => false

const empty_state = (generation = 1) => Object.freeze({
  seq: 0,
  generation,
  items: Object.freeze([]),
  notify: EMPTY_NOTIFY,
  dock: null,
})

const invoke = async (fn) => {
  const result = await Promise.resolve().then(fn).catch(the_error)
  return result === undefined ? true : result
}

export const create_disconnected_backend = (mode = 'service') => {
  const state = empty_state()
  return Object.freeze({
    mode: MODES.includes(mode) ? mode : 'disconnected',
    status: 'disconnected',
    state: () => state,
    menus: () => null,
    poll: async () => the_false(),
    command: async (message) => new Error(`tray: ${String(message?.type ?? 'command')} unavailable`),
    set_context: () => the_false(),
    close: async () => true,
  })
}

export const create_embedded_backend = ({
  bus = null,
  watcher = null,
  notifications = null,
  output = null,
  panel = null,
  scaleMilli = 1000,
  theme = {},
  iconSize = 22,
  now = Date.now,
  autoStart = true,
} = {}) => {
  const owned = watcher === null && bus !== null
  const source = watcher ?? (bus === null ? null : create_watcher({ bus, icon_target: iconSize }))
  const state = { seq: 0, generation: 1, last_key: null, open_key: null, menu_seq: 0, menu: null, closed: false, failed: false }
  let context = { output, panel, scaleMilli, theme, iconSize, dockRect: null }
  let starting = Promise.resolve(true)

  const start = async () => {
    if (source === null || typeof source.start !== 'function' || source.started === true) return true
    const done = await Promise.resolve().then(() => source.start()).catch(the_error)
    if (done instanceof Error) state.failed = true
    return done
  }

  if (owned && autoStart) starting = start()

  const items_of = () => (source === null || typeof source.items !== 'function' ? [] : source.items()).map(item_record)

  const snapshot = () => {
    const items = items_of()
    const notify = notify_of(notifications)
    const key = JSON.stringify([items, notify])
    if (key !== state.last_key) {
      state.last_key = key
      state.seq += 1
    }
    return Object.freeze({
      seq: state.seq,
      generation: state.generation,
      items: Object.freeze(items),
      notify,
      dock: null,
    })
  }

  const require_source = () => {
    if (source !== null) return source
    return new Error('tray: no embedded watcher')
  }

  const menu_open = async (key) => {
    const target = require_source()
    if (target instanceof Error) return target
    const model = await invoke(() => target.menu_for(String(key)))
    if (model instanceof Error) return model
    state.open_key = String(key)
    state.menu_seq += 1
    state.menu = model
    return model
  }

  const menu_action = async (message) => {
    const target = require_source()
    if (target instanceof Error) return target
    const key = String(message.key ?? state.open_key ?? '')
    const selected = await invoke(() => target.select(key, String(message.action ?? '')))
    if (selected instanceof Error || selected === false) return selected
    if (typeof target.menu_for === 'function' && state.open_key === key) {
      const model = await invoke(() => target.menu_for(key))
      if (!(model instanceof Error)) state.menu = model
    }
    return selected
  }

  const command = async (message = {}) => {
    const target = source
    const type = String(message.type ?? '')
    if (type === 'menu_open') return menu_open(message.key)
    if (type === 'menu_close') {
      state.open_key = null
      state.menu = null
      return true
    }
    if (type === 'notify_click') {
      const notices = notifications
      if (notices !== null && typeof notices.toggle_centre === 'function') return invoke(() => notices.toggle_centre())
      return new Error('tray: notifications unavailable')
    }
    if (target === null) return new Error(`tray: ${type || 'command'} unavailable`)
    if (type === 'icon_activate') {
      return invoke(() => target.activate(message.key, message.rootX ?? 0, message.rootY ?? 0))
    }
    if (type === 'icon_secondary') {
      return invoke(() => target.secondary(message.key, message.rootX ?? 0, message.rootY ?? 0))
    }
    if (type === 'icon_context') {
      if (typeof target.context !== 'function') return new Error('tray: context unavailable')
      return invoke(() => target.context(message.key, message.rootX ?? 0, message.rootY ?? 0))
    }
    if (type === 'icon_scroll') {
      if (typeof target.scroll !== 'function') return new Error('tray: scroll unavailable')
      return invoke(() => target.scroll(message.key, message.delta ?? 0, message.orientation ?? 'vertical'))
    }
    if (type === 'menu_action') return menu_action(message)
    if (type === 'menu_about_to_show') {
      if (typeof target.menu_about_to_show !== 'function') return the_false()
      const key = String(message.key ?? state.open_key ?? '')
      const done = await invoke(() => target.menu_about_to_show(key, Math.trunc(Number(message.nodeId ?? 0) || 0)))
      if (done instanceof Error || done === false) return done
      if (state.open_key !== null) {
        const model = await invoke(() => target.menu_for(state.open_key))
        if (!(model instanceof Error)) state.menu = model
      }
      return done
    }
    return new Error(`tray: unknown command ${type}`)
  }

  const poll = async () => {
    const errors = []
    const target = source
    if (target !== null && typeof target.pump === 'function') {
      const result = await Promise.resolve().then(() => target.pump()).catch(the_error)
      if (result instanceof Error) errors.push(result)
    }
    if (notifications !== null && typeof notifications.pump === 'function') {
      const at = typeof now === 'function' ? now : Date.now
      const result = await Promise.resolve().then(() => notifications.pump(at())).catch(the_error)
      if (result instanceof Error) errors.push(result)
    }
    return errors.length === 0 ? true : errors[0]
  }

  const close = async () => {
    if (state.closed) return true
    state.closed = true
    for (const target of [source, notifications]) {
      if (target !== null && target !== undefined && typeof target.stop === 'function') {
        await Promise.resolve().then(() => target.stop()).catch(the_noop)
      }
    }
    state.open_key = null
    state.menu = null
    return true
  }

  return Object.freeze({
    mode: 'embedded',
    get status() {
      if (state.closed) return 'disconnected'
      return state.failed ? 'disconnected' : 'embedded'
    },
    get ready() {
      return starting
    },
    start,
    state: snapshot,
    menus: () => state.menu,
    menu_key: () => state.open_key,
    poll,
    command,
    set_context(next = {}) {
      context = { ...context, ...next }
      return true
    },
    context: () => Object.freeze({ ...context }),
    close,
  })
}

export const create_tray_backend = (options = {}) => {
  const env_mode = options.env?.DOMINUX_TRAY_EMBEDDED
  const requested = options.mode === undefined
    ? (env_mode === '1' || options.embedded === true ? 'embedded' : 'service')
    : String(options.mode)
  if (requested === 'embedded') return create_embedded_backend(options)
  if (requested === 'service') return create_service_backend(options)
  return create_disconnected_backend(requested)
}

export const EMPTY_STATE = empty_state()
