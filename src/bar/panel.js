import { exit, onSignal, SIG, FD, waitAny } from 'rt:os'
import { env, readFile, stat } from 'rt:io'
import { frame_interval_ms } from './config.js'
import { create_bar } from './index.js'
import { create_shader_surface } from './gpu.js'
import { palette_of } from './theme.js'
import { create_typeface } from './typeface.js'
import { create_popup } from '../tray/popup.js'

import { create_notifications } from '../notify/index.js'
import { create_registry } from '../tray/registry.js'
import { create_menu_proxy } from '../tray/menu-proxy.js'
import { button_action, root_point } from '../tray/sni/input.js'
import { create_watcher } from '../tray/sni/index.js'
import { create_tray_backend } from '../tray/backend.js'
import { target_size } from '../icon/scale.js'
import { create_theme_resolver } from '../icon/theme.js'
import { resolve_roles } from './roles.js'
import { backend_icons_of, create_backend_watcher, tray_mode_of } from './tray.js'
import { create_presenter } from './present.js'
import { create_bar_metrics } from '../inspect/bar-metrics.js'
import { self_pid } from '../inspect/pid.js'
import { create_tooltip_window } from './tooltip-window.js'
import { create_hover_warm } from './hover.js'
import { create_host } from '../tray/host.js'
import {
  bus_or_error,
  BUTTON_PRESS,
  connect,
  icons_of,
  LEAVE_NOTIFY,
  MOTION_NOTIFY,
  open_dock,
  pacing_ms,
  poll_providers,
  PROVIDER_POLL_MS,
  providers_of,
  RECONNECT_MAX_MS,
  RECONNECT_MS,
  SENSOR_MS,
  surface_of,
  toggle_element,
  trace,
} from './panel/support.js'
import { the_error, the_null } from '../async.js'
const as_closed = () => ({ closed: true })
const READ_EVENTS = FD.READABLE | FD.HANGUP | FD.ERROR
const wait_ready = async (surface, popup_fd, timeout_ms) => {
  const entries = []
  const surface_fd = Number(surface?.connection?.fd ?? surface?.fd)
  if (Number.isInteger(surface_fd) && surface_fd >= 0) entries.push({ fd: surface_fd, events: READ_EVENTS })
  if (Number.isInteger(popup_fd) && popup_fd >= 0 && popup_fd !== surface_fd) {
    entries.push({ fd: popup_fd, events: READ_EVENTS })
  }
  if (entries.length === 0) return typeof surface?.wait === 'function' ? surface.wait(timeout_ms) : false
  const settings = { timeout: Math.max(0, Math.ceil(Number(timeout_ms) || 0)) }
  const ready = await waitAny(entries, settings).catch(the_error)
  return Array.isArray(ready) && ready.length > 0
}
export const create_panel = async (
  { socket, config, output = null, primary = true, milli = 1000, applets = false, parent_pid = 0, dump_layout = false },
) => {
  const surface = await surface_of({ socket, config, output }),
    text = await create_typeface({ height: config.height, scale: config.scale })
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
  const metrics = create_bar_metrics({
    pid: await self_pid(),
    output: output === null ? 'root' : output.name,
    primary,
    backend: renderer.backend,
    width: surface.width,
    height: surface.height,
    configuredFps: config.fps,
  })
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
  const overlay = await create_tooltip_window({
    connection: surface.connection,
    id_base: surface.id_base,
    root: surface.root,
    depth: surface.depth,
  }).catch(the_error)
  if (overlay instanceof Error) console.error(`dominux bar: tooltip overlay unavailable: ${overlay.message}`)
  const tooltip = overlay instanceof Error ? null : overlay
  const rect = output === null
    ? { x: 0, y: 0, width: surface.screen_width, height: surface.screen_height }
    : { x: output.x, y: output.y, width: output.width, height: output.height }
  const strip = config.tray || applets
  const roles = resolve_roles({ primary, config, roles: env('DOMINUX_BAR_ROLES') })
  const service_mode = strip && tray_mode_of({ config, env }) === 'service'
  const owns_dock = roles.dock,
    owns_notifications = !service_mode && roles.notifications,
    owns_watcher = !service_mode && roles.watcher
  const sni_menus = new Map()
  const icon_size = target_size({ height: surface.height })
  const icon_theme = env('DOMINUX_ICON_THEME') || 'hicolor', icon_color = config.theme.text ?? '#e7e7f2'
  let watcher = null, tray_source = null, tray_backend = null, host = null
  const icon_resolver = create_theme_resolver({
    readFile,
    stat,
    env,
    target: icon_size,
    scale: milli / 1000,
    theme: icon_theme,
    color: icon_color,
  })
  const bus = service_mode ? null : await bus_or_error(owns_dock, owns_notifications, owns_watcher),
    online = bus !== null && !(bus instanceof Error)
  if (!service_mode && !online && (owns_dock || owns_notifications)) {
    console.error(`dominux bar: dbus unavailable: ${bus.message}`)
  }
  const notifications = online && owns_notifications
    ? create_notifications({
      bus,
      open_popup: () => popup,
      theme: config.theme,
      display: rect,
      milli,
      top_inset: surface.height,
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
  let last_poll = poll_providers(registry, null, Date.now())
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
  const centres = () =>
    notifications !== null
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
  const record_of = (key) =>
    tray_source === null
      ? null
      : typeof tray_source.record === 'function'
      ? tray_source.record(key)
      : tray_source.items().find((entry) => entry.key === key) ?? null
  const open_icon = async (key, x, window_y, button) => {
    if (tray_source === null) return
    const point = root_point({ surface_x: surface.x, surface_y: surface.y, x, y: window_y }), record = record_of(key)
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
    if (action.kind === 'context') return tray_source.context(key, point.root_x, point.root_y).catch(the_error)
    if (action.kind === 'secondary') return tray_source.secondary(key, point.root_x, point.root_y).catch(the_error)
    if (action.kind === 'scroll') return tray_source.scroll(key, action.delta, action.orientation).catch(the_error)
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
    position: config.position,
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
    watcher = create_watcher({ bus, icon_target: icon_size, icon_resolver, milli, icon_theme, icon_color })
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
  console.error(
    `dominux bar: ${bar.backend} ${config.position} ${surface.width}x${surface.height}+${surface.x}+${surface.y}${label} on ${socket}`,
  )
  const frame_ms = frame_interval_ms(config.fps),
    done_sensors = () => {
      sensors_busy = false
    }
  const stop = onSignal(SIG.SIGTERM)
  const interrupt = onSignal(SIG.SIGINT)
  let last_sensors = 0, sensors_busy = false, last_present = 0, failed = false, orphaned = false, last_parent = 0
  let i3 = await connect(env('I3SOCK')), retry_ms = RECONNECT_MS, next_i3 = Date.now() + retry_ms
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
    last_poll = poll_providers(registry, last_poll, now)
    if (tray_backend !== null) {
      await tray_backend.poll().catch(the_error)
      sync_service()
    }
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
          x: event.x,
          y: event.y,
          button: event.detail,
          hit: hit?.id ?? null,
          kind: hit?.kind ?? null,
          notify: bar.layout().notify,
          left_end: bar.layout().left_end,
        })
        if (host !== null && hit?.kind !== 'provider' && hit?.kind !== 'sni') await host.close()
        if (centres() && hit?.id !== 'notify') await hide_centre()
      }
      if (dock !== null) await dock.handle(event)
    }
    if (host !== null) {
      const message = await host.poll()
      if (message !== null) trace('page', { ...message, host_seq: host.seq, handle: host.has_handle })
    }
    if (now - last_sensors >= SENSOR_MS && !sensors_busy) {
      sensors_busy = true
      last_sensors = now - (now % SENSOR_MS)
      bar.update().then(done_sensors, done_sensors)
    }
    if (notifications !== null) await notifications.pump(now).catch(the_error)
    if (notifications !== null && typeof notifications.summary === 'function') {
      const summary = await Promise.resolve().then(() => notifications.summary()).catch(the_error)
      if (!(summary instanceof Error)) bar.set_notify(summary)
    }
    if (i3 === null && now >= next_i3) {
      i3 = await connect(env('I3SOCK'))
      next_i3 = now + retry_ms
      retry_ms = i3 === null ? Math.min(RECONNECT_MAX_MS, retry_ms * 2) : RECONNECT_MS
    }
    if (i3 !== null) {
      const status = await i3.poll().catch(as_closed)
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
    const active = centres() ? 'notify' : host?.open_id ?? ''
    // The loop polls raw fds directly; one readiness turn lets pending sensor reads complete.
    if (sensors_busy) await wait_ready(surface, -1, 0)
    bar.set_active(active)
    if (dock !== null) {
      await dock.set_active(active !== '')
      await dock.place(bar.dock_rect())
    }
    if (tooltip !== null) {
      const scene = active === '' ? bar.tooltip() : null
      if (scene === null) await tooltip.hide()
      else {
        await tooltip.show({
          x: surface.x + scene.box.x,
          y: surface.y + scene.box.y,
          width: scene.box.width,
          height: scene.box.height,
          pixels: scene.pixels,
          key: scene.key,
        })
      }
    }
    const ready = frame_ms === 0 || last_present === 0 || now - last_present >= frame_ms, throttled = !ready
    const frame_started = Date.now()
    const drew = throttled ? false : await bar.frame(now / 1000)
    const render_ms = Date.now() - frame_started
    let present_ms = 0
    if (drew) {
      const present_started = Date.now()
      const shown = await presenter.present().catch(the_error)
      present_ms = Date.now() - present_started
      if (shown instanceof Error) {
        console.error(`dominux bar: present failed: ${shown.message}`)
        failed = true
        break
      }
      last_present = Date.now()
    }
    metrics.frame({ at: Date.now(), drew, renderMs: render_ms, presentMs: present_ms })
    const wait_now = Date.now()
    const deadlines = [pacing_ms(throttled, frame_ms, wait_now - last_present)]
    deadlines.push(Math.max(1, last_sensors + SENSOR_MS - wait_now))
    if (registry !== null && last_poll !== null) deadlines.push(Math.max(1, last_poll + PROVIDER_POLL_MS - wait_now))
    if (parent_pid > 0) deadlines.push(Math.max(1, last_parent + 1000 - wait_now))
    if (i3 === null) deadlines.push(Math.max(1, next_i3 - wait_now))
    const wait = Math.max(1, Math.ceil(Math.min(...deadlines)))
    let popup_fd = -1
    if (popup.active === true || (host !== null && host.busy === true) || centres()) {
      const fd = typeof popup.fd === 'function' ? await Promise.resolve().then(() => popup.fd()).catch(the_error) : -1
      if (!(fd instanceof Error) && Number.isInteger(Number(fd)) && Number(fd) >= 0) popup_fd = Number(fd)
    }
    await wait_ready(surface, popup_fd, wait)
  }
  if (i3 !== null) i3.close()
  if (watcher !== null) await watcher.stop().catch(the_error)
  if (notifications !== null) await notifications.stop().catch(the_error)
  if (tray_backend !== null) await tray_backend.close().catch(the_error)
  if (host !== null) await host.close()
  if (online) await bus.close().catch(the_error)
  if (dock !== null) await dock.release()
  if (tooltip !== null) await tooltip.close()
  await metrics.close().catch(the_error)
  await presenter.close().catch(the_error)
  await surface.close()
  stop.dispose?.()
  interrupt.dispose?.()
  if (orphaned) exit(0)
  return failed ? 1 : 0
}
