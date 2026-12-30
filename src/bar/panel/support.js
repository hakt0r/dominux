import { env } from 'rt:io'
import { create_dock } from '../../tray/dock.js'
import { create_audio } from '../../tray/audio/index.js'
import { create_account } from '../../tray/account/index.js'
import { create_bt } from '../../tray/bt/index.js'
import { create_energy } from '../../tray/energy/index.js'
import { create_net } from '../../tray/net/index.js'
import { panel_geometry } from '../outputs.js'
import { connect_surface, pixel_of } from '../x11.js'
import { connect_i3 } from '../i3.js'
import { connect as connect_bus } from '../../dbus/index.js'
import { tooltip_text } from '../model.js'
import { the_error } from '../../async.js'
export const SENSOR_MS = 250, PROVIDER_POLL_MS = 250, RECONNECT_MS = 3000, RECONNECT_MAX_MS = 60000, ACTIVE_MS = 16
export const BUTTON_PRESS = 4, MOTION_NOTIFY = 6, LEAVE_NOTIFY = 8
const DEFAULT_BACKGROUND = '#12121d'
const ICON_GLYPH = '󰐃'
const STATUS_TONES = Object.freeze({ Active: 'text', NeedsAttention: 'warn', Passive: 'dim' })
const PROVIDERS = Object.freeze({
  audio: create_audio,
  bt: create_bt,
  net: create_net,
  energy: create_energy,
  account: create_account,
})
const PROVIDER_ORDER = Object.freeze(['audio', 'bt', 'net', 'energy', 'account'])
const tracing = env('DOMINUX_BAR_TRACE') === '1'
export const trace = (label, value) => {
  if (tracing) console.error(`dominux bar: ${label}`, JSON.stringify(value))
}
export const toggle_element = (host, id, x, window_y) => {
  trace('open', { id, x, y: window_y, host: host !== null })
  return host === null
    ? Promise.resolve(null)
    : Promise.resolve(host.open_id === id ? host.close() : host.open(id, x, window_y)).catch(the_error)
}
const provider_names = () => {
  const wanted = env('DOMINUX_BAR_PROVIDERS')
  if (wanted === null || wanted === '') return PROVIDER_ORDER
  const names = wanted.split(',').map((name) => name.trim()).filter((name) => PROVIDERS[name] !== undefined)
  return names.length === 0 ? PROVIDER_ORDER : names
}
const create_providers = () => provider_names().map((name) => PROVIDERS[name]())
const notification_provider_of = (notifications) =>
  notifications === null || typeof notifications.provider !== 'function' ? null : notifications.provider() ?? null
export const providers_of = (strip, notifications) => {
  if (!strip) return []
  const notify = notification_provider_of(notifications)
  return notify === null ? create_providers() : [...create_providers(), notify]
}
export const icons_of = (items) =>
  items.map((item) => ({
    key: item.key,
    icon: item.icon ?? null,
    glyph: item.glyph ?? ICON_GLYPH,
    tone: STATUS_TONES[item.status] ?? 'text',
    title: item.title ?? '',
    tooltip: tooltip_text(item.tooltip),
    attention: item.attention ?? null,
    overlay: item.overlay ?? null,
  }))
export const bus_or_error = async (dock, notifications, sni) =>
  !notifications && !(dock && sni) ? new Error('no D-Bus roles are enabled') : connect_bus().catch(the_error)
export const pacing_ms = (throttled, frame_ms, since) =>
  frame_ms > 0 || throttled ? Math.max(1, Math.ceil(frame_ms - since)) : ACTIVE_MS
const kick_poll = (registry, now) => {
  registry.poll(now).catch(the_error)
  return now
}
export const poll_providers = (registry, last_poll, now) =>
  registry === null || (last_poll !== null && now - last_poll < PROVIDER_POLL_MS) ? last_poll : kick_poll(registry, now)
export const connect = async (socket) => {
  const connected = await connect_i3(socket).catch(the_error)
  if (!(connected instanceof Error)) return connected
  console.error(`dominux bar: i3 ipc unavailable: ${connected.message}`)
  return null
}
const watch_dock = (dock, bar, offscreen) => {
  const sync = () => bar.set_dock_count(dock.model.icons().length)
  const handle = dock.handle, place = dock.place
  sync()
  return {
    ...dock,
    async handle(event) {
      const result = await handle(event)
      sync()
      return result
    },
    async place(rect) {
      await place(rect ?? offscreen)
    },
  }
}
export const open_dock = async ({ surface, config, bar }) => {
  if (!config.tray || config.dock_width <= 0) return null
  const rect = bar.dock_rect()
  if (rect === null || rect.width <= 0) return null
  const dock = await create_dock({
    channel: surface.channel,
    id_base: surface.id_base,
    root: surface.root,
    parent: surface.window,
    screen: surface.screen,
    x: rect.x,
    y: 0,
    width: rect.width,
    height: surface.height,
    background: pixel_of(config.theme.panel ?? DEFAULT_BACKGROUND),
    visual: surface.visual,
    depth: surface.depth,
    argb_visual: Number(env('DOMINUX_TRAY_VISUAL')) || 0,
  }).catch(the_error)
  if (!(dock instanceof Error)) {
    const offscreen = { x: surface.width, width: rect.width, height: surface.height }
    return watch_dock(dock, bar, offscreen)
  }
  console.error(`dominux bar: system tray unavailable: ${dock.message}`)
  return null
}
export const surface_of = async ({ socket, config, output }) => {
  const geometry = output === null ? null : panel_geometry(output, config)
  return connect_surface({
    socket,
    x: geometry === null ? 0 : geometry.x,
    y: geometry === null ? null : geometry.y,
    width: geometry === null ? config.width : geometry.width,
    height: config.height,
    position: config.position,
    background: config.theme.panel ?? DEFAULT_BACKGROUND,
  })
}
