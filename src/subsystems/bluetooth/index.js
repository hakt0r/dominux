import { env } from 'rt:io'

const ENV_KEYS = Object.freeze([
  'DOMINUX_SCOPE', 'DOMINUX_RUNTIME_DIR', 'DOMINUX_SERVICE_STATE_DIR',
  'DBUS_SYSTEM_BUS_ADDRESS', 'DBUS_SESSION_BUS_ADDRESS',
  'DOMINUX_BT_BUS_ADDRESS', 'DOMINUX_BT_BUS', 'DOMINUX_BT_ADAPTER',
])
const the_error = (error) => error
const noop = () => {}

const load_deps = async () => {
  const [bus, store, config, backend, service] = await Promise.all([
    import('../../dbus/bus.js'),
    import('../../bt/store.js'),
    import('../../bt/config.js'),
    import('../../bt/backend.js'),
    import('../../bt/service.js'),
  ])
  return {
    connect_bus: bus.connect,
    create_store: store.create_store,
    load_config: config.load_config,
    open_mgmt_transport: backend.open_mgmt_transport,
    create_service: service.create_service,
  }
}

const env_map = (ctx) => {
  if (ctx.env !== null && typeof ctx.env === 'object') return ctx.env
  return Object.fromEntries(ENV_KEYS.map((key) => [key, env(key)]).filter(([, value]) => typeof value === 'string'))
}

const wait_signal = (signal) =>
  signal?.aborted === true
    ? Promise.resolve()
    : new Promise((resolve) => signal?.addEventListener?.('abort', resolve, { once: true }))

const wait_tick = (signal, ms) =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve()
      return
    }
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal?.addEventListener?.('abort', finish, { once: true })
  })

const log_error = (ctx, error) => {
  if (error === null || error === undefined) return
  if (typeof ctx.log === 'function') ctx.log(String(error?.message ?? error))
  else console.error(`bluetooth: ${error?.message ?? error}`)
}

const resolve_bus = async (ctx, config, connect_bus) => {
  if (ctx.bus !== undefined && ctx.bus !== null) return ctx.bus
  const connect = typeof ctx.connect === 'function' ? ctx.connect : connect_bus
  return Promise.resolve()
    .then(() => connect({ address: config.bus_address, transport: ctx.bus_transport ?? null }))
    .catch(the_error)
}

const resolve_transport = async (ctx, open_mgmt_transport) => {
  const injected_native = ctx.native_backend ?? (ctx.native !== null && typeof ctx.native === 'object' ? ctx.native : null)
  if (ctx.mgmt_transport !== undefined && ctx.mgmt_transport !== null) {
    return { transport: ctx.mgmt_transport, backend: injected_native }
  }
  if (ctx.transport !== undefined && ctx.transport !== null) {
    return { transport: ctx.transport, backend: injected_native }
  }
  if (ctx.native === false) return { transport: null, backend: injected_native }
  const opened = await open_mgmt_transport({ open_backend: ctx.open_backend ?? null }).catch(the_error)
  if (opened instanceof Error) {
    log_error(ctx, opened)
    return { transport: null, backend: injected_native }
  }
  if (opened === null || opened === undefined) return { transport: null, backend: injected_native }
  return {
    transport: opened.transport ?? opened,
    backend: injected_native ?? opened.backend ?? null,
  }
}

export const run_bluetooth = async (ctx = {}) => {
  const deps = await load_deps()
  const runtime = ctx.runtime ?? null
  const state = ctx.state ?? null
  const config = ctx.config ?? deps.load_config({ env: env_map(ctx), runtime, state })
  const store = ctx.store ?? (typeof config.state_dir === 'string' && config.state_dir !== ''
    ? deps.create_store({ dir: config.state_dir })
    : null)
  const bus = await resolve_bus(ctx, config, deps.connect_bus)
  if (bus instanceof Error || bus === null || bus === undefined) {
    log_error(ctx, bus ?? new Error('bluetooth: no D-Bus connection'))
    if (typeof ctx.status === 'function') ctx.status('offline: D-Bus unavailable')
    await wait_signal(ctx.signal)
    return
  }
  const bus_owned = !(ctx.bus !== undefined && ctx.bus !== null)
  const resolved = await resolve_transport(ctx, deps.open_mgmt_transport)
  const transport = resolved.transport
  const service = deps.create_service({
    bus,
    transport,
    store,
    config,
    now: typeof ctx.now === 'function' ? ctx.now : Date.now,
    rfkill: ctx.rfkill ?? null,
    connect_device: ctx.connect_device ?? null,
    connection_options: ctx.connection_options ?? {},
    native: resolved.backend,
    sound: ctx.sound ?? ctx.sound_server ?? null,
    on_error: (error) => log_error(ctx, error),
  })
  const started = await Promise.resolve().then(() => service.start()).catch(the_error)
  if (started instanceof Error) {
    log_error(ctx, started ?? new Error('bluetooth: service start failed'))
    if (typeof ctx.status === 'function') ctx.status(`offline: ${started?.message ?? 'service start failed'}`)
    await Promise.resolve().then(() => service.stop()).catch(noop)
    if (bus_owned && typeof bus.close === 'function') await Promise.resolve().then(() => bus.close()).catch(noop)
    await wait_signal(ctx.signal)
    return
  }
  if (typeof ctx.status === 'function') ctx.status(`adapters: ${service.adapters().size}`)
  await Promise.resolve().then(() => ctx.ready?.()).catch(the_error)
  const tick_ms = Number.isInteger(ctx.tick_ms) && ctx.tick_ms > 0 ? ctx.tick_ms : 100
  while (ctx.signal?.aborted !== true) {
    if (typeof bus.pump === 'function') {
      const pumped = await Promise.resolve().then(() => bus.pump()).catch(the_error)
      if (pumped instanceof Error) log_error(ctx, pumped)
    }
    const ticked = await Promise.resolve().then(() => service.tick()).catch(the_error)
    if (ticked instanceof Error) log_error(ctx, ticked)
    await wait_tick(ctx.signal, tick_ms)
  }
  await Promise.resolve().then(() => service.stop()).catch(noop)
  if (bus_owned && typeof bus.close === 'function') await Promise.resolve().then(() => bus.close()).catch(noop)
}
