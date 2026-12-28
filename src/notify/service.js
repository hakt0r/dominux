// service — org.freedesktop.Notifications on top of a `src/dbus` bus. It owns
// the name, answers the four spec methods, and keeps the toast in step with the
// queue. No socket, no X11, no blocking.

import { create_centre } from './centre.js'
import { create_notification_icons, has_icon_source } from './icons.js'
import { create_model } from './model.js'
import { DISMISS_ACTION, toast_document, toast_height, toast_position, toast_width } from './kit.js'
import { CENTRE_WIDTH, centre_document, centre_height } from './kit.js'
import { menu_of } from './menu.js'
import { create_popup } from '../tray/popup.js'
import { clamp_milli } from '../display.js'

export const NOTIFICATIONS_NAME = 'org.freedesktop.Notifications'
export const NOTIFICATIONS_PATH = '/org/freedesktop/Notifications'
export const NOTIFICATIONS_INTERFACE = 'org.freedesktop.Notifications'
export const CAPABILITIES = Object.freeze(['body', 'body-markup', 'actions', 'icon-static', 'persistence', 'replace'])
export const capabilities_of = ({ icon_static = true } = {}) => Object.freeze(
  CAPABILITIES.filter((entry) => entry !== 'icon-static' || icon_static === true),
)
export const SERVER_INFORMATION = Object.freeze(['dominux', 'dominux', '0.5', '1.2'])

const DEFAULT_DISPLAY = Object.freeze({ width: 1920, height: 1080 })
const UNKNOWN_METHOD = 'org.freedesktop.DBus.Error.UnknownMethod'
const NAME_OWNED = 1
const NAME_ALREADY_OWNED = 4
const NAME_TAKEN = 3
const TOP_INDEX = 0
const MAX_MENU_FRACTION = 0.75

const the_error = (error) => error
const the_noop_icon = () => null
const noop = () => {}

const call_rule = () => ({ type: 'method_call', path: NOTIFICATIONS_PATH, interface: NOTIFICATIONS_INTERFACE })

export const create_notifications = ({
  bus,
  open_popup = () => create_popup(),
  theme = {},
  now = Date.now,
  display = DEFAULT_DISPLAY,
  milli = 1000,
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
    return {
      raw: {
        x: Number(raw?.x) || 0,
        y: Number(raw?.y) || 0,
        width: Number(raw?.width) || DEFAULT_DISPLAY.width,
        height: Number(raw?.height) || DEFAULT_DISPLAY.height,
      },
      ratio,
      origin: { x: Number(raw?.x) || 0, y: Number(raw?.y) || 0 },
      logical: {
        width: Math.round((Number(raw?.width) || DEFAULT_DISPLAY.width) / ratio),
        height: Math.round((Number(raw?.height) || DEFAULT_DISPLAY.height) / ratio),
      },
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
    : supports_icons !== undefined ? supports_icons : icon_decoder
  const icons_unavailable =
    icons === false || icons === null || icon_resolver === false || icon_resolver === null ||
    resolve_icon === false || resolve_icon === null || open_popup === null || open_popup === false ||
    decode === false || decode === null || icon_decoder === false || icon_decoder === null ||
    supports_icons === false
  const can_show_icons = !icons_unavailable && (declared_icons === undefined || declared_icons === true)
  const capabilities = capabilities_of({ icon_static: can_show_icons })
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

  const safe_send = (fields) => {
    try {
      return Promise.resolve(bus.send(fields)).catch(noop)
    } catch {
      return Promise.resolve()
    }
  }

  const safe_emit = (message) => {
    try {
      return Promise.resolve(bus.emit(message)).catch(noop)
    } catch {
      return Promise.resolve()
    }
  }

  const emit = (events) => {
    for (const event of events) emit_one(event)
    return events.length
  }

  const emit_one = (event) =>
    safe_emit({
      path: NOTIFICATIONS_PATH,
      interface: NOTIFICATIONS_INTERFACE,
      member: event.member,
      signature: event.signature,
      body: event.body,
      destination: null,
    })

  const centre = create_centre({ model, emit, now })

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
        ? await Promise.resolve().then(() => icon_engine.resolve(raw)).catch(the_noop_icon)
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
        // The spec declares four out args, not one struct: a struct here makes
        // GDBus wrap it as ((ssss)) and libnotify rejects the reply.
        return reply(message, 'ssss', [...SERVER_INFORMATION])
      default:
        return reply_error(message, UNKNOWN_METHOD)
    }
  }

  const on_call = (message) => {
    Promise.resolve().then(() => dispatch_call(message)).catch(noop)
    return null
  }

  const request_name = () => Promise.resolve().then(() => bus.request_name(NOTIFICATIONS_NAME, 0)).catch(the_error)

  const start = async () => {
    if (state.started !== null) return state.started
    const result = await request_name()
    const code = result instanceof Error ? NAME_TAKEN : Math.trunc(Number(result?.code))
    if (code === NAME_OWNED || code === NAME_ALREADY_OWNED) {
      state.owned = true
      const unsubscribe = await Promise.resolve().then(() => bus.on(call_rule(), on_call)).catch(the_error)
      state.unsubscribe = typeof unsubscribe === 'function' ? unsubscribe : null
    }
    state.started = Object.freeze({ code: Number.isFinite(code) ? code : NAME_TAKEN })
    return state.started
  }

  const dispatch_centre = async (message) => {
    if (message.type === 'dismiss' || message.action === DISMISS_ACTION) return hide_centre()
    if (message.type !== 'action') return null
    await centre.act(message.action, message.fields ?? null)
    state.rendered_key = null
    await render()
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

  const popup_instance = async () => {
    if (state.popup === false) return null
    if (state.popup !== undefined) return state.popup
    const factory = typeof open_popup === 'function' ? open_popup : () => open_popup
    const created = await Promise.resolve().then(factory).catch(the_error)
    if (created === null || created === undefined || created instanceof Error) {
      state.popup = false
      return null
    }
    state.popup = created
    return created
  }

  const render_key = (top) =>
    state.centre_open ? `centre:${centre.revision()}` : `toast:${top.id}:${token_of(top)}`

  // Notifications belong to the panel's output, not the root: `origin` is that
  // output's top-left in physical pixels.
  const box_at = (at, width, height) => {
    const { origin, ratio } = display_state
    return {
      x: origin.x + Math.round(at.x * ratio),
      y: origin.y + Math.round(at.y * ratio),
      width: Math.round(width * ratio),
      height: Math.round(height * ratio),
    }
  }

  const toast_box = (top) =>
    box_at(
      toast_position(display_state.logical, toast_width(top), TOP_INDEX),
      toast_width(top),
      toast_height(top),
    )

  const centre_box = (model) =>
    box_at(
      toast_position(display_state.logical, CENTRE_WIDTH, TOP_INDEX),
      CENTRE_WIDTH,
      Math.min(centre_height(model), Math.round(display_state.logical.height * MAX_MENU_FRACTION)),
    )

  const forget_handle = () => {
    state.handle = null
    state.top_id = null
    state.rendered_key = null
  }

  const close_handle = async () => {
    const handle = state.handle
    forget_handle()
    if (handle !== null) await handle.close().catch(the_error)
  }

  const usable = () => state.handle !== null && state.handle.closed !== true

  const prefetch = async (popup, document, box) => {
    if (typeof popup.prefetch !== 'function') return
    await Promise.resolve().then(() => popup.prefetch(document, box.width, box.height)).catch(noop)
  }

  const place = async (popup, id, document, box) => {
    if (usable()) {
      const updated = await state.handle.update(document).catch(the_error)
      const moved = await state.handle.move(box).catch(the_error)
      const stayed = updated !== false && moved !== false && !(updated instanceof Error) && !(moved instanceof Error)
      if (stayed) {
        state.top_id = id
        return true
      }
    }
    await close_handle()
    await prefetch(popup, document, box)
    const handle = await popup.open({ document, ...box }).catch(the_error)
    if (handle === null || handle === undefined || handle instanceof Error) return false
    state.handle = handle
    state.top_id = id
    return true
  }

  const centre_scene = () => {
    const model = menu_of(centre.read())
    return { id: null, document: centre_document(model, theme), box: centre_box(model) }
  }

  const toast_scene = (top) => ({ id: top.id, document: toast_document(top, theme), box: toast_box(top) })

  const render = async () => {
    if (!state.centre_open && busy_now()) {
      forget_handle()
      return null
    }
    const top = centre.active()
    if (!state.centre_open && top === null) {
      if (state.handle !== null) await close_handle()
      return null
    }
    const key = render_key(top)
    if (key === state.rendered_key) return null
    const popup = await popup_instance()
    if (popup === null) return null
    const scene = state.centre_open ? centre_scene() : toast_scene(top)
    const written = await place(popup, scene.id, scene.document, scene.box)
    if (written) state.rendered_key = key
    return null
  }

  const pump = async (at = now()) => {
    if (!state.owned) return 0
    const closed = emit(model.expire(Number(at) || 0))
    // While the bar's menu host owns the popup, polling it here would steal the
    // host's page messages along with the frames.
    if (!state.centre_open && busy_now()) {
      forget_handle()
      return closed
    }
    await drain()
    await render()
    return closed
  }

  const show_centre = async () => {
    const opening = !state.centre_open
    state.centre_open = true
    state.rendered_key = null
    if (opening) centre.mark_seen()
    await render()
    return true
  }

  const hide_centre = async () => {
    if (!state.centre_open) return false
    state.centre_open = false
    state.rendered_key = null
    await close_handle()
    return false
  }

  const toggle_centre = () => (state.centre_open ? hide_centre() : show_centre())

  const set_display = (next = null, next_milli = undefined) => {
    const raw = next !== null && typeof next === 'object' ? next : display_state.raw
    const value = next_milli === undefined ? Math.round(display_state.ratio * 1000) : next_milli
    display_state = display_state_of({ ...display_state.raw, ...raw }, value)
    state.rendered_key = null
    return geometry()
  }

  const geometry = () => Object.freeze({
    x: display_state.raw.x,
    y: display_state.raw.y,
    width: display_state.raw.width,
    height: display_state.raw.height,
    milli: Math.round(display_state.ratio * 1000),
  })

  const ask = (spec) => {
    const pending = centre.ask(spec)
    state.rendered_key = null
    Promise.resolve().then(() => render()).catch(noop)
    return pending
  }

  const close_all = () => {
    const closed = centre.close_all()
    state.rendered_key = null
    Promise.resolve().then(() => render()).catch(noop)
    return closed
  }

  const stop = async () => {
    centre.flush_asks()
    state.centre_open = false
    if (typeof state.unsubscribe === 'function') state.unsubscribe()
    state.unsubscribe = null
    if (state.owned && typeof bus.release_name === 'function') await Promise.resolve(bus.release_name(NOTIFICATIONS_NAME)).catch(noop)
    state.owned = false
    await close_handle()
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
