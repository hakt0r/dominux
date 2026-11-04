// bar — a shader-style status strip. The field is a WGSL compute pass writing a
// storage texture that DRI3 exports as a dma-buf and Present puts on the X11
// dock, so no frame is read back to the CPU.

import { onSignal, SIG } from 'rt:os'
import { env } from 'rt:io'
import {
  config_path, frame_interval_ms, load_config, normalize_config, sample_config, scaled_geometry,
} from './config.js'
import { display_path, read_display } from '../display.js'
import { create_bar } from './index.js'
import { create_shader_surface, probe_shader } from './gpu.js'
import { palette_of } from './theme.js'
import { create_typeface } from './typeface.js'
import { create_dock } from '../tray/dock.js'
import { create_host } from '../tray/host.js'
import { create_popup } from '../tray/popup.js'
import { create_audio } from '../tray/audio/index.js'
import { create_account } from '../tray/account/index.js'
import { create_bt } from '../tray/bt/index.js'
import { create_energy } from '../tray/energy/index.js'
import { create_net } from '../tray/net/index.js'
import { create_registry } from '../tray/registry.js'
import { create_watcher } from '../tray/sni/index.js'
import { connect as connect_bus } from '../dbus/index.js'
import { create_notifications } from '../notify/index.js'
import { connect_i3 } from './i3.js'
import { connect_surface, pixel_of } from './x11.js'
import { create_presenter } from './present.js'

const SENSOR_MS = 250
const RECONNECT_MS = 3000
const RECONNECT_MAX_MS = 60000
const IDLE_MS = 8
const DEFAULT_BACKGROUND = '#12121d'
const BUTTON_PRESS = 4
const MOTION_NOTIFY = 6
const LEAVE_NOTIFY = 8

const the_error = (error) => error

const tracing = env('DOMINUX_BAR_TRACE') === '1'
const trace = (label, value) => {
  if (tracing) console.error(`dominux bar: ${label}`, JSON.stringify(value))
}

const toggle_element = (host, id, x, window_y) => {
  trace('open', { id, x, y: window_y, host: host !== null })
  if (host === null) return Promise.resolve(null)
  const action = host.open_id === id ? host.close() : host.open(id, x, window_y)
  return Promise.resolve(action).catch(the_error)
}

const create_providers = () => [create_audio(), create_bt(), create_net(), create_energy(), create_account()]

const notification_provider_of = (notifications) => {
  if (notifications === null || typeof notifications.provider !== 'function') return null
  return notifications.provider() ?? null
}

const providers_of = (tray, notifications) => {
  if (!tray) return []
  const notify = notification_provider_of(notifications)
  return notify === null ? create_providers() : [...create_providers(), notify]
}

const STATUS_TONES = Object.freeze({ Active: 'text', NeedsAttention: 'warn', Passive: 'dim' })
const ICON_GLYPH = '󰐃'
const RIGHT_BUTTON = 3
const MIDDLE_BUTTON = 2

const icons_of = (items) =>
  items.map((item) => ({
    key: item.key,
    icon: item.icon ?? null,
    glyph: item.glyph ?? ICON_GLYPH,
    tone: STATUS_TONES[item.status] ?? 'text',
  }))

const menu_proxy = ({ registry, sni_menus, watcher_of }) => ({
  menu: (id) => registry.menu(id) ?? sni_menus.get(String(id)) ?? null,
  act: async (id, action, fields = null) => {
    if (registry.has(id)) return registry.act(id, action, fields)
    sni_menus.delete(String(id))
    const watcher = watcher_of()
    return watcher === null ? false : watcher.select(id, action)
  },
})

const bus_or_error = async (tray, notifications, sni) => {
  if (!notifications && !(tray && sni)) return new Error('no D-Bus roles are enabled')
  return connect_bus().catch(the_error)
}

const socket_of = (display) => {
  const match = /^:(\d+)/.exec(String(display ?? ''))
  if (match !== null) return `/tmp/.X11-unix/X${match[1]}`
  return String(display ?? '').includes('/') ? String(display) : null
}


const parse = (argv) => {
  const options = {}
  const flags = { probe: false, dumpConfig: false, dumpLayout: false, config: null }
  const put = (key, value) => {
    if (value === undefined) return
    const parsed = Number(value)
    if (Number.isFinite(parsed)) options[key] = parsed
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = String(argv[index])
    const value = argv[index + 1]
    if (arg === '--probe') flags.probe = true
    else if (arg === '--dump-config') flags.dumpConfig = true
    else if (arg === '--dump-layout') flags.dumpLayout = true
    else if (arg === '--config') { flags.config = value; index += 1 }
    else if (arg === '--display' || arg === '-d') { options.display = value; index += 1 }
    else if (arg === '--socket') { options.socket = value; index += 1 }
    else if (arg === '--height') { put('height', value); index += 1 }
    else if (arg === '--width') { put('width', value); index += 1 }
    else if (arg === '--fps') { put('fps', value); index += 1 }
    else if (arg === '--scale') { put('scale', value); index += 1 }
    else if (arg === '--position') { if (value !== undefined) options.position = value; index += 1 }
    else if (arg === '--dock-width') { put('dock_width', value); index += 1 }
    else if (arg === '--no-tray') options.tray = false
    else if (arg === '--no-sni') options.sni = false
    else if (arg === '--no-notify') options.notifications = false
    else if (arg.startsWith(':')) options.display = arg
  }
  return { options, flags }
}

const resolve_socket = (options) =>
  options.socket ?? socket_of(options.display) ?? socket_of(env('DISPLAY')) ?? '/tmp/.X11-unix/X1'

const pacing_ms = (throttled, frame_ms, since) => {
  if (throttled) return Math.max(1, Math.ceil(frame_ms - since))
  return IDLE_MS
}

// A bar without i3 silently loses its workspaces; the reason must be visible.
const connect = async (socket) => {
  const connected = await connect_i3(socket).catch(the_error)
  if (!(connected instanceof Error)) return connected
  console.error(`dominux bar: i3 ipc unavailable: ${connected.message}`)
  return null
}

const open_dock = async ({ surface, config, bar }) => {
  if (!config.tray || config.dock_width <= 0) return null
  const rect = bar.dock_rect() ?? { x: 0, width: config.dock_width }
  const dock = await create_dock({
    channel: surface.channel,
    id_base: surface.id_base,
    root: surface.root,
    parent: surface.window,
    screen: surface.screen,
    x: rect.x,
    y: 0,
    width: config.dock_width,
    height: surface.height,
    background: pixel_of(config.theme.panel ?? DEFAULT_BACKGROUND),
    visual: surface.visual,
  }).catch(the_error)
  if (!(dock instanceof Error)) return dock
  console.error(`dominux bar: system tray unavailable: ${dock.message}`)
  return null
}

export const run = async (argv = []) => {
  const { options, flags } = parse(argv)
  if (flags.probe) {
    console.log(JSON.stringify(await probe_shader()))
    return 0
  }
  if (flags.dumpConfig) {
    console.log(sample_config().trimEnd())
    return 0
  }
  const file = await load_config(config_path(flags.config))
  const base = normalize_config(file, options)
  // The display scale multiplies whatever height and dock width the file or CLI already chose.
  const { milli } = await read_display(display_path())
  const config = { ...base, ...scaled_geometry(base, milli) }
  const socket = resolve_socket(options)
  const text = await create_typeface({ height: config.height, scale: config.scale })
  const surface = await connect_surface({
    socket,
    width: config.width,
    height: config.height,
    position: config.position,
    background: config.theme.panel ?? DEFAULT_BACKGROUND,
  })
  const popup = create_popup()
  const renderer = await create_shader_surface({
    width: surface.width,
    height: surface.height,
    palette: palette_of(config.theme),
  })
  if (renderer instanceof Error) {
    console.error(`dominux bar: ${renderer.message}`)
    await surface.close()
    return 1
  }
  const presenter = await create_presenter({
    connection: surface.connection,
    window: surface.window,
    depth: surface.depth,
    surface: renderer,
  }).catch(the_error)
  if (presenter instanceof Error) {
    console.error(`dominux bar: dri3/present unavailable: ${presenter.message}`)
    await surface.close()
    return 1
  }
  const sni_menus = new Map()
  let watcher = null
  let host = null
  const bus = await bus_or_error(config.tray, config.notifications, config.sni)
  const online = !(bus instanceof Error)
  if (!online && config.tray) console.error(`dominux bar: dbus unavailable: ${bus.message}`)
  const notifications = online && config.notifications
    ? create_notifications({
      bus,
      open_popup: () => popup,
      theme: config.theme,
      display: { width: surface.screen_width, height: surface.screen_height },
      milli,
      busy: () => host !== null && host.open_id !== null,
    })
    : null
  const registry = config.tray ? create_registry(providers_of(config.tray, notifications)) : null
  const centres = () => notifications !== null && notifications.centre_open === true
  const open_element = async (id, x, window_y) => {
    if (id === 'notify') {
      if (host !== null && host.open_id !== null) await host.close()
      if (notifications !== null && typeof notifications.toggle_centre === 'function') await notifications.toggle_centre()
      return
    }
    if (centres() && typeof notifications.hide_centre === 'function') await notifications.hide_centre()
    return toggle_element(host, id, x, window_y)
  }
  const open_icon = async (key, x, window_y, button) => {
    if (watcher === null) return
    const screen_y = (config.position === 'bottom' ? surface.screen_height - surface.height : 0) + window_y
    if (button === RIGHT_BUTTON) {
      const model = await watcher.menu_for(key).catch(the_error)
      if (model instanceof Error || model === null) return
      sni_menus.set(String(key), model)
      if (host !== null) await host.open(key, x, window_y)
      return
    }
    if (button === MIDDLE_BUTTON) await watcher.secondary(key, x, screen_y).catch(the_error)
    else await watcher.activate(key, x, screen_y).catch(the_error)
  }
  const bar = await create_bar({
    width: surface.width,
    height: surface.height,
    scale: config.scale,
    theme: config.theme,
    surface: renderer,
    text,
    registry,
    tray: config.tray,
    dock_width: config.tray ? config.dock_width : 0,
    on_element: open_element,
    on_icon: open_icon,
  })
  if (flags.dumpLayout) {
    console.log(JSON.stringify(bar.layout()))
    await host?.close()
    await surface.close()
    return 0
  }
  if (online && config.tray && config.sni) {
    watcher = create_watcher({ bus })
    await watcher.start().catch(the_error)
  }
  if (registry !== null) {
    host = create_host({
      registry: menu_proxy({ registry, sni_menus, watcher_of: () => watcher }),
      theme: config.theme,
      popup,
      anchor: { width: surface.width, height: surface.height },
      screen: { width: surface.screen_width, height: surface.screen_height },
      milli,
    })
  }
  if (notifications !== null) await notifications.start().catch(the_error)
  console.error(`dominux bar: ${bar.backend} ${config.position} ${surface.width}x${surface.height} on ${socket}`)
  const frame_ms = frame_interval_ms(config.fps)
  const done_sensors = () => {
    sensors_busy = false
  }
  const stop = onSignal(SIG.SIGTERM)
  const interrupt = onSignal(SIG.SIGINT)
  let last_sensors = 0
  let sensors_busy = false
  let last_present = 0
  let failed = false
  let i3 = await connect(env('I3SOCK'))
  let retry_ms = RECONNECT_MS
  let next_i3 = Date.now() + retry_ms

  await bar.update()
  const dock = await open_dock({ surface, config, bar })
  while (stop.value === 0 && interrupt.value === 0) {
    const now = Date.now()
    if (now - last_sensors >= SENSOR_MS && !sensors_busy) {
      if (watcher !== null) bar.set_icons(icons_of(watcher.items()))
      // Sensors and the tray registry talk to sysfs and D-Bus; awaiting them
      // here would stall the frame clock for the duration of the slowest read.
      sensors_busy = true
      last_sensors = now
      bar.update().then(done_sensors, done_sensors)
    }
    if (i3 === null && now >= next_i3) {
      i3 = await connect(env('I3SOCK'))
      next_i3 = now + retry_ms
      retry_ms = i3 === null ? Math.min(RECONNECT_MAX_MS, retry_ms * 2) : RECONNECT_MS
    }
    if (i3 !== null) {
      const status = await i3.poll().catch(() => ({ closed: true }))
      if (status?.closed === true) {
        i3.close()
        i3 = null
        next_i3 = now + retry_ms
        retry_ms = Math.min(RECONNECT_MAX_MS, retry_ms * 2)
      } else if (status !== null) {
        retry_ms = RECONNECT_MS
        bar.set_status(status)
      }
    }
    for (const event of await surface.pump()) {
      if (event.type === MOTION_NOTIFY) bar.hover(event.x, event.y)
      if (event.type === LEAVE_NOTIFY) bar.hover(-1, -1)
      if (event.type === BUTTON_PRESS) {
        const hit = bar.click(event.x, event.y, event.detail)
        trace('click', {
          x: event.x, y: event.y, button: event.detail, hit: hit?.id ?? null, kind: hit?.kind ?? null,
          notify: bar.layout().notify, left_end: bar.layout().left_end,
        })
        if (host !== null && hit?.kind !== 'provider' && hit?.kind !== 'sni') await host.close()
        if (centres() && hit?.id !== 'notify' && typeof notifications.hide_centre === 'function') await notifications.hide_centre()
      }
      if (dock !== null) await dock.handle(event)
    }
    if (online) await bus.pump().catch(the_error)
    if (notifications !== null) await notifications.pump(now).catch(the_error)
    if (notifications !== null && typeof notifications.summary === 'function') {
      const summary = await Promise.resolve().then(() => notifications.summary()).catch(the_error)
      if (!(summary instanceof Error)) bar.set_notify(summary)
    }
    if (host !== null) {
      const message = await host.poll()
      if (message !== null) trace('page', { ...message, host_seq: host.seq, handle: host.has_handle })
    }
    bar.set_active(centres() ? 'notify' : host?.open_id ?? '')
    if (dock !== null) await dock.place(bar.dock_rect())
    const ready = frame_ms === 0 || last_present === 0 || now - last_present >= frame_ms
    const throttled = !ready
    const drew = throttled ? false : await bar.frame(now / 1000)
    if (drew) {
      const shown = await presenter.present().catch(the_error)
      if (shown instanceof Error) {
        console.error(`dominux bar: present failed: ${shown.message}`)
        failed = true
        break
      }
      last_present = Date.now()
    }
    const wait = pacing_ms(throttled, frame_ms, now - last_present)
    if (wait > 0) await surface.wait(wait)
  }
  if (i3 !== null) i3.close()
  if (watcher !== null) await watcher.stop().catch(the_error)
  if (notifications !== null) await notifications.stop().catch(the_error)
  if (host !== null) await host.close()
  if (online) await bus.close().catch(the_error)
  if (dock !== null) await dock.release()
  await presenter.close().catch(the_error)
  await surface.close()
  return failed ? 1 : 0
}
