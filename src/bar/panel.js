// panel — one bar surface and its process lifetime. The primary panel owns the
// XEmbed dock, org.freedesktop.Notifications and the SNI watcher; every other
// panel draws the strip only, so exactly one process can hold those names.

import { exit, onSignal, SIG } from 'rt:os'
import { env, readFile, stat } from 'rt:io'
import { frame_interval_ms } from './config.js'
import { create_bar } from './index.js'
import { create_shader_surface } from './gpu.js'
import { palette_of } from './theme.js'
import { create_typeface } from './typeface.js'
import { panel_geometry } from './outputs.js'
import { create_dock } from '../tray/dock.js'
import { create_host } from '../tray/host.js'
import { create_popup } from '../tray/popup.js'
import { create_audio } from '../tray/audio/index.js'
import { create_account } from '../tray/account/index.js'
import { create_bt } from '../tray/bt/index.js'
import { create_energy } from '../tray/energy/index.js'
import { create_net } from '../tray/net/index.js'
import { create_registry } from '../tray/registry.js'
import { create_menu_proxy } from '../tray/menu-proxy.js'
import { button_action, root_point } from '../tray/sni/input.js'
import { create_watcher } from '../tray/sni/index.js'
import { create_tray_backend } from '../tray/backend.js'
import { target_size } from '../icon/scale.js'
import { create_theme_resolver } from '../icon/theme.js'
import { resolve_roles } from './roles.js'
import { backend_icons_of, create_backend_watcher, tray_mode_of } from './tray.js'
import { connect as connect_bus } from '../dbus/index.js'
import { create_notifications } from '../notify/index.js'
import { connect_i3 } from './i3.js'
import { connect_surface, pixel_of } from './x11.js'
import { create_presenter } from './present.js'
import { create_hover_warm } from './hover.js'

const SENSOR_MS = 250
const RECONNECT_MS = 3000
const RECONNECT_MAX_MS = 60000
const IDLE_MS = 8
const DEFAULT_BACKGROUND = '#12121d'
const BUTTON_PRESS = 4
const MOTION_NOTIFY = 6
const LEAVE_NOTIFY = 8

const the_error = (error) => error
const the_null = () => null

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

const PROVIDERS = Object.freeze({
  audio: create_audio, bt: create_bt, net: create_net, energy: create_energy, account: create_account,
})
const PROVIDER_ORDER = Object.freeze(['audio', 'bt', 'net', 'energy', 'account'])

// DOMINUX_BAR_PROVIDERS=audio,net narrows the strip for a live bisect.
const provider_names = () => {
  const wanted = env('DOMINUX_BAR_PROVIDERS')
  if (wanted === null || wanted === '') return PROVIDER_ORDER
  const names = wanted.split(',').map((name) => name.trim()).filter((name) => PROVIDERS[name] !== undefined)
  return names.length === 0 ? PROVIDER_ORDER : names
}

const create_providers = () => provider_names().map((name) => PROVIDERS[name]())

const notification_provider_of = (notifications) => {
  if (notifications === null || typeof notifications.provider !== 'function') return null
  return notifications.provider() ?? null
}

const providers_of = (strip, notifications) => {
  if (!strip) return []
  const notify = notification_provider_of(notifications)
  return notify === null ? create_providers() : [...create_providers(), notify]
}

const STATUS_TONES = Object.freeze({ Active: 'text', NeedsAttention: 'warn', Passive: 'dim' })
const ICON_GLYPH = '󰐃'

const tooltip_of = (raw) => {
  if (typeof raw === 'string') return raw
  if (raw !== null && raw !== undefined && typeof raw === 'object') {
    return [raw.title, raw.description]
      .filter((part) => part !== undefined && part !== null && String(part) !== '')
      .map(String)
      .join(' · ')
  }
  return ''
}

const icons_of = (items) =>
  items.map((item) => ({
    key: item.key,
    icon: item.icon ?? null,
    glyph: item.glyph ?? ICON_GLYPH,
    tone: STATUS_TONES[item.status] ?? 'text',
    title: item.title ?? '',
    tooltip: tooltip_of(item.tooltip),
    attention: item.attention ?? null,
    overlay: item.overlay ?? null,
  }))

const bus_or_error = async (dock, notifications, sni) => {
  if (!notifications && !(dock && sni)) return new Error('no D-Bus roles are enabled')
  return connect_bus().catch(the_error)
}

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
  if (!(dock instanceof Error)) return dock
  console.error(`dominux bar: system tray unavailable: ${dock.message}`)
  return null
}

const surface_of = async ({ socket, config, output }) => {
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

export const create_panel = async ({
  socket,
  config,
  output = null,
  primary = true,
  milli = 1000,
  applets = false,
  parent_pid = 0,
  dump_layout = false,
}) => {
  const surface = await surface_of({ socket, config, output })
  const text = await create_typeface({ height: config.height, scale: config.scale })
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
  const popup = create_popup({ device: renderer.device })
  const presenter = await create_presenter({
    connection: surface.connection,
    window: surface.window,
    depth: surface.depth,
    surface: renderer,
  }).catch(the_error)
  if (presenter instanceof Error) {
    console.error(`dominux bar: present unavailable: ${presenter.message}`)
    await surface.close()
    return 1
  }
  const rect = output === null
    ? { x: 0, y: 0, width: surface.screen_width, height: surface.screen_height }
    : { x: output.x, y: output.y, width: output.width, height: output.height }
  const strip = config.tray || applets
  const roles = resolve_roles({ primary, config, roles: env('DOMINUX_BAR_ROLES') })
  const tray_mode = strip ? tray_mode_of({ config, env }) : 'embedded'
  const service_mode = tray_mode === 'service'
  const owns_dock = roles.dock
  const owns_notifications = !service_mode && roles.notifications
  const owns_watcher = !service_mode && roles.watcher
  const sni_menus = new Map()
  let watcher = null
  let tray_source = null
  let tray_backend = null
  let host = null
  const icon_size = target_size({ height: surface.height, milli })
  const icon_theme = env('DOMINUX_ICON_THEME') || 'hicolor'
  const icon_color = config.theme.text ?? '#e7e7f2'
  const icon_resolver = create_theme_resolver({
    readFile,
    stat,
    env,
    target: icon_size,
    scale: milli / 1000,
    theme: icon_theme,
    color: icon_color,
  })
  const bus = service_mode ? null : await bus_or_error(owns_dock, owns_notifications, owns_watcher)
  const online = bus !== null && !(bus instanceof Error)
  if (!service_mode && !online && (owns_dock || owns_notifications)) console.error(`dominux bar: dbus unavailable: ${bus.message}`)
  const notifications = online && owns_notifications
    ? create_notifications({
      bus,
      open_popup: () => popup,
      theme: config.theme,
      display: rect,
      milli,
      busy: () => host !== null && host.open_id !== null,
      icons: icon_resolver,
      read_file: readFile,
      stat,
      env,
      icon_target: icon_size,
      icon_theme,
      icon_color,
    })
    : null
  const registry = strip ? create_registry(providers_of(strip, notifications)) : null
  if (service_mode && strip) {
    tray_backend = create_tray_backend({
      mode: 'service',
      env: (key) => env(key),
      output: rect,
      panel: { height: surface.height, edge: config.position, theme: config.theme },
      scaleMilli: milli,
      theme: config.theme,
      iconSize: icon_size,
      sni_path: env('DOMINUX_SNI_CONTROL'),
      notify_path: env('DOMINUX_NOTIFY_CONTROL'),
    })
    tray_source = create_backend_watcher(tray_backend)
  }
  const centres = () => notifications !== null
    ? notifications.centre_open === true
    : tray_backend !== null && tray_backend.notify_state().centreOpen === true
  const hide_centre = async () => {
    if (notifications !== null && typeof notifications.hide_centre === 'function') await notifications.hide_centre()
    else if (tray_backend !== null) await tray_backend.command({ type: 'centre_hide' }).catch(the_error)
  }
  const open_element = async (id, x, window_y) => {
    const point = root_point({ surface_x: surface.x, surface_y: surface.y, x, y: window_y })
    if (id === 'notify') {
      if (host !== null && host.open_id !== null) await host.close()
      if (tray_backend !== null) {
        await tray_backend.command({ type: 'notify_click', rootX: point.root_x, rootY: point.root_y, output: rect })
        return
      }
      if (notifications !== null && typeof notifications.toggle_centre === 'function') {
        await notifications.toggle_centre()
      }
      return
    }
    if (centres()) await hide_centre()
    return toggle_element(host, id, point.root_x, window_y)
  }
  const record_of = (key) => {
    if (tray_source === null) return null
    if (typeof tray_source.record === 'function') return tray_source.record(key)
    return tray_source.items().find((entry) => entry.key === key) ?? null
  }
  const open_icon = async (key, x, window_y, button) => {
    if (tray_source === null) return
    const point = root_point({ surface_x: surface.x, surface_y: surface.y, x, y: window_y })
    const record = record_of(key)
    const action = button_action({
      button,
      item_is_menu: record?.item_is_menu === true || record?.itemIsMenu === true,
      menu_available: (record?.menu_available ?? record?.menuAvailable) !== false,
    })
    if (action === null) return
    if (action.kind === 'menu') {
      const model = await tray_source.menu_for(key).catch(the_error)
      if (model instanceof Error || model === null) {
        await tray_source.context(key, point.root_x, point.root_y).catch(the_error)
        return
      }
      sni_menus.set(String(key), model)
      if (host !== null) await host.open(key, point.root_x, window_y)
      return
    }
    if (action.kind === 'context') {
      await tray_source.context(key, point.root_x, point.root_y).catch(the_error)
      return
    }
    if (action.kind === 'secondary') {
      await tray_source.secondary(key, point.root_x, point.root_y).catch(the_error)
      return
    }
    if (action.kind === 'scroll') {
      await tray_source.scroll(key, action.delta, action.orientation).catch(the_error)
      return
    }
    await tray_source.activate(key, point.root_x, point.root_y).catch(the_error)
  }
  const bar = await create_bar({
    width: surface.width,
    height: surface.height,
    scale: config.scale,
    theme: config.theme,
    surface: renderer,
    text,
    registry,
    tray: strip,
    dock_width: owns_dock ? config.dock_width : 0,
    on_element: open_element,
    on_icon: open_icon,
  })
  const sync_service = () => {
    const snapshot = tray_backend.state()
    bar.set_icons(backend_icons_of(snapshot.items, (hash) => tray_backend.icon(hash)))
    bar.set_notify(tray_backend.notify_state().summary === null ? null : snapshot.notify)
  }
  if (dump_layout) {
    console.log(JSON.stringify(bar.layout()))
    await host?.close()
    await tray_backend?.close().catch(the_error)
    await surface.close()
    return 0
  }
  if (online && owns_watcher) {
    watcher = create_watcher({
      bus,
      icon_target: icon_size,
      icon_resolver,
      milli,
      icon_theme,
      icon_color,
    })
    tray_source = watcher
    await watcher.start().catch(the_error)
  }
  if (registry !== null) {
    host = create_host({
      registry: create_menu_proxy({ registry, sni_menus, watcher_of: () => tray_source }),
      theme: config.theme,
      popup,
      anchor: {
        width: surface.width,
        height: surface.height,
        x: surface.x,
        y: rect.y,
        outputWidth: rect.width,
        outputHeight: rect.height,
        output: rect,
        position: config.position,
      },
      screen: { width: rect.x + rect.width, height: rect.height },
      milli,
    })
  }
  if (notifications !== null) await notifications.start().catch(the_error)
  const label = output === null ? '' : ` ${output.name}${primary ? ' primary' : ''}`
  const geometry = `${surface.width}x${surface.height}+${surface.x}+${surface.y}`
  console.error(`dominux bar: ${bar.backend} ${config.position} ${geometry}${label} on ${socket}`)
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
  let last_parent = 0
  let orphaned = false
  const hover_warm = create_hover_warm({
    hit: (x, y) => {
      const hit = bar.hit_test(x, y)
      return hit?.kind === 'provider' && hit.id !== 'notify' ? hit.id : null
    },
    busy: () => host === null || host.open_id !== null,
    warm: (id) => Promise.resolve(host.warm(id)).catch(the_error),
  })

  if (tray_backend !== null) {
    await tray_backend.poll().catch(the_error)
    sync_service()
  }
  await bar.update()
  const dock = owns_dock ? await open_dock({ surface, config, bar }) : null
  if (tray_backend !== null) tray_backend.set_context({ dockRect: bar.dock_rect() })
  while (stop.value === 0 && interrupt.value === 0) {
    const now = Date.now()
    if (tray_backend !== null) {
      await tray_backend.poll().catch(the_error)
      sync_service()
    }
    // A SIGKILLed supervisor cannot stop its children; the pid is the lease.
    if (parent_pid > 0 && now - last_parent >= 1000) {
      last_parent = now
      const alive = await stat(`/proc/${parent_pid}`).catch(the_null)
      trace('lease', { parent_pid, alive: alive !== null })
      if (alive === null) {
        orphaned = true
        break
      }
    }
    if (watcher !== null) bar.set_icons(icons_of(watcher.items()))
    if (now - last_sensors >= SENSOR_MS && !sensors_busy) {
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
      if (event.type === MOTION_NOTIFY) {
        bar.hover(event.x, event.y)
        hover_warm.move(event.x, event.y)
      }
      if (event.type === LEAVE_NOTIFY) {
        bar.hover(-1, -1)
        hover_warm.leave()
      }
      if (event.type === BUTTON_PRESS) {
        hover_warm.leave()
        const hit = bar.click(event.x, event.y, event.detail)
        trace('click', {
          x: event.x, y: event.y, button: event.detail, hit: hit?.id ?? null, kind: hit?.kind ?? null,
          notify: bar.layout().notify, left_end: bar.layout().left_end,
        })
        if (host !== null && hit?.kind !== 'provider' && hit?.kind !== 'sni') await host.close()
        if (centres() && hit?.id !== 'notify') await hide_centre()
      }
      if (dock !== null) await dock.handle(event)
    }
    if (online) await bus.pump({ timeout: 2 }).catch(the_error)
    if (notifications !== null) await notifications.pump(now).catch(the_error)
    if (notifications !== null && typeof notifications.summary === 'function') {
      const summary = await Promise.resolve().then(() => notifications.summary()).catch(the_error)
      if (!(summary instanceof Error)) bar.set_notify(summary)
    }
    if (host !== null) {
      const message = await host.poll()
      if (message !== null) trace('page', { ...message, host_seq: host.seq, handle: host.has_handle })
    }
    const active = centres() ? 'notify' : host?.open_id ?? ''
    bar.set_active(active)
    if (dock !== null) await dock.set_active(active !== '')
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
  if (tray_backend !== null) await tray_backend.close().catch(the_error)
  if (host !== null) await host.close()
  if (online) await bus.close().catch(the_error)
  if (dock !== null) await dock.release()
  await presenter.close().catch(the_error)
  await surface.close()
  stop.dispose?.()
  interrupt.dispose?.()
  // WebKit's GTK thread can outlive the module; an orphan must not linger.
  if (orphaned) exit(0)
  return failed ? 1 : 0
}
