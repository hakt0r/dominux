// notify worker — owns org.freedesktop.Notifications, the notification model,
// toast/centre UI and the notify/control socket. The bus and popup are
// injectable; the control socket speaks the framed TrayBackend IPC.

import { env as runtime_env, readFile, stat } from 'rt:io'
import { connect as connect_bus } from '../../dbus/index.js'
import { create_notifications, NOTIFICATIONS_NAME } from '../../notify/service.js'
import { create_popup } from '../../tray/popup.js'
import { create_theme_resolver } from '../../icon/theme.js'
import { create_ipc_server, send_to_client } from '../../tray/ipc/socket.js'
import { control_path } from '../../tray/ipc/paths.js'

const the_error = (error) => error
const noop = () => {}
const text_of = (value) => String(value ?? '').trim()
const WAIT_MS = 8
const RETRY_MS = 500
const MAX_RETRY_MS = 30_000

const wait_signal = (signal) =>
  signal?.aborted === true
    ? Promise.resolve()
    : new Promise((resolve) => signal?.addEventListener?.('abort', resolve, { once: true }))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const read_var = (ctx, options, key) => {
  const from_options = options.env?.[key]
  if (from_options !== undefined && from_options !== null) return from_options
  const from_ctx = ctx.env?.[key]
  if (from_ctx !== undefined && from_ctx !== null) return from_ctx
  return runtime_env(key)
}

const output_of = (value) => {
  if (value === null || value === undefined || typeof value !== 'object') return null
  const width = Number(value.width)
  const height = Number(value.height)
  if (!(width > 0) || !(height > 0)) return null
  return { x: Number(value.x) || 0, y: Number(value.y) || 0, width, height }
}

const summary_state_of = (service) => {
  if (service === null || service === undefined) {
    return { summary: Object.freeze({ count: 0, unread: 0, seq: 0, latest: null }), centreOpen: false }
  }
  return {
    summary: service.summary(),
    centreOpen: service.centre_open === true,
  }
}

const popup_factory_of = (options) => {
  if (options.open_popup !== undefined) return options.open_popup
  if (options.popup !== undefined) return options.popup === null ? null : () => options.popup
  return () => create_popup()
}

const probe_popup = async (options) => {
  if (options.popup_available !== undefined) return options.popup_available === true
  if (options.icon_static !== undefined) return options.icon_static === true
  if (options.open_popup !== undefined || options.popup !== undefined) return true
  const module = await import('../../backend/popup.js').catch(the_error)
  if (module instanceof Error) return false
  const loaded = await Promise.resolve().then(() => module.load_popup()).catch(the_error)
  return !(loaded instanceof Error)
}

const CTX_OPTIONS = Object.freeze([
  'bus', 'service', 'notifications_factory', 'connect_bus', 'open_popup', 'popup',
  'display', 'now', 'icons', 'icon_resolver', 'read_file', 'stat', 'milli',
  'icon_target', 'iconSize', 'icon_theme', 'icon_color', 'color', 'theme',
  'icon_static', 'supports_icons', 'icon_decoder', 'popup_available',
])

const options_of = (ctx, raw_options) => {
  const from_ctx = Object.fromEntries(CTX_OPTIONS.filter((key) => ctx[key] !== undefined).map((key) => [key, ctx[key]]))
  const deps = ctx.deps !== null && typeof ctx.deps === 'object' ? ctx.deps : {}
  return { ...from_ctx, ...deps, ...(raw_options ?? {}) }
}

export const start_notify = async (ctx = {}, raw_options = {}) => {
  const options = options_of(ctx, raw_options)
  const runtime = text_of(options.runtime ?? ctx.runtime) || text_of(read_var(ctx, options, 'DOMINUX_RUNTIME_DIR'))
  const socket_path = text_of(options.control_path) || control_path('notify', runtime)
  const inherited = typeof options.listen === 'function'
    ? options.listen('control')
    : typeof ctx.listen === 'function' ? ctx.listen('control') : null
  const fd = Number.isInteger(options.control_fd)
    ? options.control_fd
    : Number.isInteger(inherited) ? inherited : null
  const log = typeof ctx.log === 'function'
    ? (message) => ctx.log(`notify: ${message}`)
    : (message) => console.error(`notify: ${message}`)
  const now = typeof options.now === 'function' ? options.now : Date.now
  const icon_target = Number(options.icon_target ?? options.iconSize) > 0
    ? Math.trunc(Number(options.icon_target ?? options.iconSize))
    : 22
  const icon_theme = text_of(options.icon_theme) || 'hicolor'
  const icon_color = options.icon_color ?? options.color ?? '#e7e7f2'
  const popup_available = await probe_popup(options)
  const icon_resolver = options.icon_resolver ?? options.icons ?? create_theme_resolver({
    readFile: options.read_file ?? readFile,
    stat: options.stat ?? stat,
    env: (key) => read_var(ctx, options, key),
    target: icon_target,
    scale: Number(options.milli ?? 1000) / 1000,
    theme: icon_theme,
    color: icon_color,
  })

  let bus = options.bus ?? null
  let service = options.service ?? null
  let seq = 0
  let last_key = null
  let generation = 1
  let closed = false
  let next_bus_attempt = 0
  let failures = 0

  const state_of = () => {
    const { summary, centreOpen } = summary_state_of(service)
    return { summary, centreOpen, key: JSON.stringify([summary, centreOpen]) }
  }

  const send_state = (client, state, force = false) => {
    if (!force && client.context.last_key === state.key) return
    client.context.last_key = state.key
    send_to_client(server.state, client, {
      v: 1,
      type: 'notify_state',
      seq,
      summary: state.summary,
      centreOpen: state.centreOpen,
    })
  }

  const broadcast_state = (force = false) => {
    const state = state_of()
    if (force || state.key !== last_key) {
      last_key = state.key
      seq += 1
    }
    for (const client of server.client_list()) {
      const needed = client.context.needs_state === true
      if (needed) client.context.needs_state = false
      send_state(client, state, force || needed)
    }
    return state
  }

  const reply = (message, result = {}) => Object.freeze({ v: 1, type: 'reply', seq: message.seq ?? null, ok: true, ...result })

  const failure_reply = (message, error) => {
    const detail = error instanceof Error ? error.message : String(error ?? 'notify: request failed')
    return Object.freeze({ v: 1, type: 'reply', seq: message.seq ?? null, ok: false, error: detail })
  }

  const apply_output = (client, message) => {
    const output = output_of(message.output) ?? output_of(client.context.output)
    if (output !== null) {
      client.context.output = output
      service?.set_display(output, Number(message.scaleMilli) > 0 ? Number(message.scaleMilli) : undefined)
    }
    if (Number(message.scaleMilli) > 0) client.context.scaleMilli = Number(message.scaleMilli)
    if (message.panel !== undefined) client.context.panel = message.panel
    if (message.iconSize !== undefined) client.context.iconSize = message.iconSize
    return output
  }

  const handler = async (client, frame) => {
    if (frame.kind !== 'json') return null
    const message = frame.message
    if (message.type === 'hello' || message.type === 'context') {
      apply_output(client, message)
      const state = state_of()
      send_state(client, state, true)
      return reply(message, {})
    }
    if (message.type === 'resync') {
      const state = state_of()
      send_state(client, state, true)
      return reply(message, { generation })
    }
    if (message.type === 'notify_click') {
      apply_output(client, message)
      if (service === null) return failure_reply(message, 'notify: bus unavailable')
      const result = await Promise.resolve().then(() => service.toggle_centre()).catch(the_error)
      if (result instanceof Error) return failure_reply(message, result)
      broadcast_state(false)
      return reply(message, { result })
    }
    if (message.type === 'centre_show') {
      if (service === null) return failure_reply(message, 'notify: bus unavailable')
      const result = await Promise.resolve().then(() => service.show_centre()).catch(the_error)
      if (result instanceof Error) return failure_reply(message, result)
      broadcast_state(false)
      return reply(message, { result })
    }
    if (message.type === 'centre_hide') {
      if (service === null) return failure_reply(message, 'notify: bus unavailable')
      const result = await Promise.resolve().then(() => service.hide_centre()).catch(the_error)
      if (result instanceof Error) return failure_reply(message, result)
      broadcast_state(false)
      return reply(message, { result })
    }
    if (message.type === 'centre_toggle') {
      if (service === null) return failure_reply(message, 'notify: bus unavailable')
      const result = await Promise.resolve().then(() => service.toggle_centre()).catch(the_error)
      if (result instanceof Error) return failure_reply(message, result)
      broadcast_state(false)
      return reply(message, { result })
    }
    if (message.type === 'mark_seen') {
      if (service === null) return failure_reply(message, 'notify: bus unavailable')
      const result = await Promise.resolve().then(() => service.mark_seen()).catch(the_error)
      broadcast_state(false)
      return reply(message, { result })
    }
    if (message.type === 'dismiss_all' || message.type === 'close_all') {
      if (service === null) return failure_reply(message, 'notify: bus unavailable')
      const result = await Promise.resolve().then(() => service.close_all()).catch(the_error)
      broadcast_state(false)
      return reply(message, { result })
    }
    if (message.type === 'action' || message.type === 'centre_action') {
      if (service === null) return failure_reply(message, 'notify: bus unavailable')
      const result = await Promise.resolve()
        .then(() => service.centre_action(String(message.action ?? ''), message.fields ?? null))
        .catch(the_error)
      if (result instanceof Error) return failure_reply(message, result)
      broadcast_state(false)
      return reply(message, { result: result === undefined ? true : result })
    }
    if (message.type === 'summary') {
      const state = state_of()
      return reply(message, {
        summary: state.summary,
        centreOpen: state.centreOpen,
        capabilities: service === null ? [] : service.capabilities(),
      })
    }
    return failure_reply(message, `notify: unknown message ${message.type}`)
  }

  let server = null
  server = await create_ipc_server({
    path: socket_path,
    fd,
    on_client: (client) => {
      client.context = { output: null, panel: null, scaleMilli: Number(options.milli) || 1000, iconSize: icon_target, last_key: null, needs_state: true }
      send_to_client(server.state, client, { v: 1, type: 'welcome', service: 'notify', generation })
      const state = state_of()
      send_state(client, state, true)
      client.context.needs_state = false
    },
    on_message: handler,
  }).catch(the_error)
  if (server instanceof Error) return server

  const create_service = async (connected_bus) => {
    if (typeof options.notifications_factory === 'function') {
      return options.notifications_factory({ bus: connected_bus, icons: icon_resolver, open_popup: popup_factory_of(options) })
    }
    const open_popup = popup_factory_of(options)
    return create_notifications({
      bus: connected_bus,
      open_popup,
      theme: options.theme ?? {},
      now,
      display: options.display ?? { width: 1920, height: 1080 },
      milli: Number(options.milli) > 0 ? Number(options.milli) : 1000,
      icons: options.icons === false || options.icon_resolver === false ? false : icon_resolver,
      read_file: options.read_file ?? readFile,
      stat: options.stat ?? stat,
      env: (key) => read_var(ctx, options, key),
      icon_target,
      icon_theme,
      icon_color,
      icon_static: options.icon_static ?? popup_available,
      supports_icons: options.supports_icons,
      icon_decoder: options.icon_decoder,
    })
  }

  const ensure_bus = async () => {
    if (service !== null) return true
    const at = now()
    if (at < next_bus_attempt) return false
    const connected = bus ?? await Promise.resolve()
      .then(() => options.connect_bus ? options.connect_bus() : connect_bus())
      .catch(the_error)
    if (connected instanceof Error) {
      failures += 1
      next_bus_attempt = now() + Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.min(failures, 8))
      return false
    }
    bus = connected
    const created = await Promise.resolve().then(() => create_service(connected)).catch(the_error)
    if (created instanceof Error) {
      log(`notification service creation failed: ${created.message}`)
      bus = null
      failures += 1
      next_bus_attempt = now() + Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.min(failures, 8))
      return false
    }
    const started = await Promise.resolve().then(() => created.start()).catch(the_error)
    if (started instanceof Error) {
      log(`notification service start failed: ${started.message}`)
      bus = null
      failures += 1
      next_bus_attempt = now() + Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.min(failures, 8))
      return false
    }
    service = created
    failures = 0
    next_bus_attempt = 0
    last_key = null
    broadcast_state(true)
    return true
  }

  const tick = async () => {
    if (closed) return
    if (bus !== null && bus.connected === false) {
      await Promise.resolve().then(() => service?.stop?.()).catch(noop)
      await Promise.resolve().then(() => bus?.close?.()).catch(noop)
      service = null
      bus = null
      next_bus_attempt = 0
      broadcast_state(true)
    }
    if (service === null) await ensure_bus()
    if (bus !== null && typeof bus.pump === 'function') await Promise.resolve().then(() => bus.pump()).catch(noop)
    if (service !== null) {
      await Promise.resolve().then(() => service.pump(now())).catch(noop)
      broadcast_state(false)
    }
  }

  const status = () => ({
    service: 'notify',
    connected: service !== null,
    name: NOTIFICATIONS_NAME,
    generation,
    seq,
    clients: server.clients(),
    control: socket_path,
    capabilities: service === null ? [] : service.capabilities(),
    summary: state_of().summary,
    centreOpen: state_of().centreOpen,
  })

  const handle = {
    service: 'notify',
    server,
    get notifications() {
      return service
    },
    get bus() {
      return bus
    },
    get generation() {
      return generation
    },
    get closed() {
      return closed
    },
    status,
    tick,
    broadcast_state: (force = false) => broadcast_state(force),
    close: async () => {
      if (closed) return true
      closed = true
      await server.close().catch(noop)
      if (service !== null && typeof service.stop === 'function') await Promise.resolve().then(() => service.stop()).catch(noop)
      if (bus !== null && typeof bus.close === 'function') await Promise.resolve().then(() => bus.close()).catch(noop)
      service = null
      bus = null
      return true
    },
  }

  const status_line = (value) => value.connected
    ? `notify ready; ${value.summary.count} active; ${value.summary.unread} unread`
    : 'notify degraded: no bus'

  await ensure_bus()
  if (typeof ctx.status === 'function') ctx.status(status_line(status()))
  if (typeof ctx.ready === 'function') ctx.ready()
  return handle
}

export const run_notify = async (ctx = {}, options = {}) => {
  const deps = ctx.deps !== null && typeof ctx.deps === 'object' ? ctx.deps : {}
  const options_map = options !== undefined && options !== null && Object.keys(options).length > 0 ? options : deps
  const handle = await start_notify(ctx, options_map)
  if (handle instanceof Error) throw handle
  try {
    const live = { value: true }
    const loop = (async () => {
      while (live.value && !handle.closed) {
        await handle.tick().catch(noop)
        if (!live.value || handle.closed) break
        await sleep(WAIT_MS)
      }
    })()
    await wait_signal(ctx.signal)
    live.value = false
    await loop.catch(noop)
    return 0
  } finally {
    await handle.close()
  }
}
