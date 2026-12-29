import { create_centre } from './centre.js'
import { create_notification_icons, has_icon_source } from './icons.js'
import { create_model } from './model.js'
import { noop, the_error, the_null } from '../async.js'
import { DISMISS_ACTION } from './kit.js'
import { create_view } from './service-view.js'
import { create_popup } from '../tray/popup.js'
import { clamp_milli } from '../display.js'
export const NOTIFICATIONS_NAME = 'org.freedesktop.Notifications'
export const NOTIFICATIONS_PATH = '/org/freedesktop/Notifications'
export const NOTIFICATIONS_INTERFACE = 'org.freedesktop.Notifications'
export const CAPABILITIES = Object.freeze(['body', 'body-markup', 'actions', 'icon-static', 'persistence', 'replace'])
export const SERVER_INFORMATION = Object.freeze(['dominux', 'dominux', '0.5', '1.2'])
const D_DISPLAY = Object.freeze({ width: 1920, height: 1080 })
const UNKNOWN_METHOD = 'org.freedesktop.DBus.Error.UnknownMethod'
const call_rule = () => ({ type: 'method_call', path: NOTIFICATIONS_PATH, interface: NOTIFICATIONS_INTERFACE })
export const capabilities_of = ({ icon_static = true } = {}) =>
  Object.freeze(CAPABILITIES.filter((entry) => entry !== 'icon-static' || icon_static === true))
export const create_notifications = ({
  bus,
  open_popup = () => create_popup(),
  theme = {},
  now = Date.now,
  display = D_DISPLAY,
  milli = 1000,
  top_inset = 0,
  busy = () => false,
  icons = undefined,
  icon_resolver = undefined,
  resolve_icon = undefined,
  read_file = undefined,
  readFile = undefined,
  stat = undefined,
  env = undefined,
  home = undefined,
  xdg_data_home = undefined,
  xdg_data_dirs = undefined,
  native = undefined,
  decode = undefined,
  icon_static = undefined,
  supports_icons = undefined,
  icon_decoder = undefined,
  icon_target = 22,
  icon_theme = 'hicolor',
  icon_color = undefined,
} = {}) => {
  const ratio_of = (value) => clamp_milli(value) / 1000
  const display_state_of = (raw, value) => {
    const ratio = ratio_of(value)
    const x = Number(raw?.x) || 0, y = Number(raw?.y) || 0
    const width = Number(raw?.width) || D_DISPLAY.width, height = Number(raw?.height) || D_DISPLAY.height
    return {
      raw: { x, y, width, height },
      ratio,
      origin: { x, y },
      logical: { width: Math.round(width / ratio), height: Math.round(height / ratio) },
    }
  }
  let display_state = display_state_of(display, milli)
  const icon_engine = create_notification_icons({
    resolver: icons ?? icon_resolver ?? resolve_icon,
    read_file,
    readFile,
    stat,
    env,
    home,
    xdg_data_home,
    xdg_data_dirs,
    native,
    decode,
    target: icon_target,
    scale: ratio_of(milli),
    theme: icon_theme,
    color: icon_color ?? (theme !== null && typeof theme === 'object' ? theme.text ?? '#e7e7f2' : '#e7e7f2'),
  })
  const declared_icons = icon_static !== undefined
    ? icon_static
    : supports_icons !== undefined
    ? supports_icons
    : icon_decoder
  const icons_unavailable = icons === false || icons === null || icon_resolver === false || icon_resolver === null ||
    resolve_icon === false || resolve_icon === null || open_popup === null || open_popup === false ||
    decode === false || decode === null || icon_decoder === false || icon_decoder === null || supports_icons === false
  const capabilities = capabilities_of({
    icon_static: !icons_unavailable && (declared_icons === undefined || declared_icons === true),
  })
  const model = create_model()
  const state = {
    owned: false,
    started: null,
    unsubscribe: null,
    popup: undefined,
    handle: null,
    top_id: null,
    rendered_key: null,
    centre_open: false,
  }
  const is_busy = typeof busy === 'function' ? busy : () => false
  const busy_now = () => is_busy() === true
  const tokens = new WeakMap()
  let next_token = 0
  const token_of = (record) => {
    const known = tokens.get(record)
    if (known !== undefined) return known
    next_token += 1
    tokens.set(record, next_token)
    return next_token
  }
  const safe = (run) => {
    try {
      return Promise.resolve(run()).catch(noop)
    } catch {
      return Promise.resolve()
    }
  }
  const safe_send = (fields) => safe(() => bus.send(fields))
  const safe_emit = (message) => safe(() => bus.emit(message))
  const emit = (events) => {
    for (const event of events) {
      safe_emit({
        path: NOTIFICATIONS_PATH,
        interface: NOTIFICATIONS_INTERFACE,
        member: event.member,
        signature: event.signature,
        body: event.body,
        destination: null,
      })
    }
    return events.length
  }
  const centre = create_centre({ model, emit, now })
  const view = create_view({
    state,
    centre,
    theme,
    open_popup,
    get_display: () => display_state,
    token_of,
    busy_now,
    top_inset,
  })
  const reply = (message, signature, body) =>
    safe_send({ type: 'method_return', destination: message.sender, replySerial: message.serial, signature, body })
  const reply_error = (message, errorName) =>
    safe_send({
      type: 'error',
      destination: message.sender,
      replySerial: message.serial,
      errorName,
      signature: 's',
      body: ['unknown method'],
    })
  const notify = async (message) => {
    const [app_name, replaces_id, app_icon, summary, body, actions, hints, expire_timeout] = message.body ?? []
    const raw = { app_name, replaces_id, app_icon, summary, body, actions, hints, expire_timeout }
    const fast = icon_engine.resolve_sync(raw)
    const icon = fast !== null
      ? fast
      : has_icon_source(raw)
      ? await Promise.resolve().then(() => icon_engine.resolve(raw)).catch(the_null)
      : null
    const record = model.add({ ...raw, icon }, now())
    state.rendered_key = null
    return reply(message, 'u', [record.id])
  }
  const close_notification = (message) => {
    const record = model.get(Number(message.body?.[0]) || 0)
    centre.close(record)
    state.rendered_key = null
    return reply(message, '', [])
  }
  const dispatch_call = (message) => {
    if (!state.owned) return null
    switch (message.member) {
      case 'Notify':
        return notify(message)
      case 'CloseNotification':
        return close_notification(message)
      case 'GetCapabilities':
        return reply(message, 'as', [[...capabilities]])
      case 'GetServerInformation':
        return reply(message, 'ssss', [...SERVER_INFORMATION])
      default:
        return reply_error(message, UNKNOWN_METHOD)
    }
  }
  const on_call = (message) => {
    Promise.resolve().then(() => dispatch_call(message)).catch(noop)
    return null
  }
  const start = async () => {
    if (state.started !== null) return state.started
    const result = await Promise.resolve().then(() => bus.request_name(NOTIFICATIONS_NAME, 0)).catch(the_error)
    const code = result instanceof Error ? 3 : Math.trunc(Number(result?.code))
    if (code === 1 || code === 4) {
      state.owned = true
      const unsubscribe = await Promise.resolve().then(() => bus.on(call_rule(), on_call)).catch(the_error)
      state.unsubscribe = typeof unsubscribe === 'function' ? unsubscribe : null
    }
    state.started = Object.freeze({ code: Number.isFinite(code) ? code : 3 })
    return state.started
  }
  const hide_centre = async () => {
    if (!state.centre_open) return false
    state.centre_open = false
    state.rendered_key = null
    await view.close_handle()
    return false
  }
  const dispatch_centre = async (message) => {
    if (message.type === 'dismiss' || message.action === DISMISS_ACTION) return hide_centre()
    if (message.type !== 'action') return null
    await centre.act(message.action, message.fields ?? null)
    state.rendered_key = null
    await view.render()
    return null
  }
  const dispatch_message = (message) => {
    if (state.centre_open) return dispatch_centre(message)
    const record = centre.active()
    if (message.type === 'dismiss' || message.action === DISMISS_ACTION) {
      state.rendered_key = null
      return centre.answer(record, null)
    }
    if (message.type !== 'action') return null
    const text = String(message.action ?? '')
    if (text.startsWith('notify:submit:')) {
      state.rendered_key = null
      return centre.act(text, message.fields ?? null)
    }
    if (record === null) return null
    if (record.prompt !== null) return text === '' ? null : centre.answer(record, null)
    emit(model.invoke(record.id, text))
    state.rendered_key = null
    return null
  }
  const drain = async () => {
    const handle = state.handle
    if (handle === null) return
    const message = await handle.poll().catch(the_error)
    if (message === null || message instanceof Error) return
    await Promise.resolve(dispatch_message(message)).catch(the_error)
  }
  const pump = async (at = now()) => {
    if (!state.owned) return 0
    const closed = emit(model.expire(Number(at) || 0))
    if (!state.centre_open && busy_now()) {
      view.forget_handle()
      return closed
    }
    await drain()
    await view.render()
    return closed
  }
  const show_centre = async () => {
    const opening = !state.centre_open
    state.centre_open = true
    state.rendered_key = null
    if (opening) centre.mark_seen()
    await view.render()
    return true
  }
  const toggle_centre = () => state.centre_open ? hide_centre() : show_centre()
  const geometry = () =>
    Object.freeze({
      x: display_state.raw.x,
      y: display_state.raw.y,
      width: display_state.raw.width,
      height: display_state.raw.height,
      milli: Math.round(display_state.ratio * 1000),
    })
  const set_display = (next = null, next_milli = undefined) => {
    const raw = next !== null && typeof next === 'object' ? next : display_state.raw
    const value = next_milli === undefined ? Math.round(display_state.ratio * 1000) : next_milli
    display_state = display_state_of({ ...display_state.raw, ...raw }, value)
    state.rendered_key = null
    return geometry()
  }
  const ask = (spec) => {
    const pending = centre.ask(spec)
    state.rendered_key = null
    Promise.resolve().then(() => view.render()).catch(noop)
    return pending
  }
  const close_all = () => {
    const closed = centre.close_all()
    state.rendered_key = null
    Promise.resolve().then(() => view.render()).catch(noop)
    return closed
  }
  const stop = async () => {
    centre.flush_asks()
    state.centre_open = false
    if (typeof state.unsubscribe === 'function') state.unsubscribe()
    state.unsubscribe = null
    if (state.owned && typeof bus.release_name === 'function') {
      await Promise.resolve(bus.release_name(NOTIFICATIONS_NAME)).catch(noop)
    }
    state.owned = false
    await view.close_handle()
  }
  return Object.freeze({
    start,
    pump,
    stop,
    provider: () => centre.provider(),
    summary: () => centre.summary(),
    mark_seen: () => centre.mark_seen(),
    ask,
    close_all,
    toggle_centre,
    show_centre,
    hide_centre,
    set_display,
    geometry,
    capabilities: () => Object.freeze([...capabilities]),
    centre_action: (action, fields = null) => centre.act(action, fields),
    get centre_open() {
      return state.centre_open
    },
  })
}
