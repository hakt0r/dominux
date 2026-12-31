import { attempt, noop } from '../../async.js'
import { connect as connect_bus } from '../../dbus/index.js'
import { create_portal, PORTAL_NAME } from './service.js'
import { read_var, retry_delay, sleep, WAIT_MS, wait_signal } from '../worker.js'
export const start_portal = async (ctx = {}, raw_options = {}) => {
  const deps = ctx.deps !== null && typeof ctx.deps === 'object' ? ctx.deps : {}
  const options = { ...deps, ...(raw_options ?? {}) }
  const log = typeof ctx.log === 'function'
    ? (message) => ctx.log(`portal: ${message}`)
    : (message) => console.error(`portal: ${message}`)
  const now = typeof options.now === 'function' ? options.now : Date.now
  let bus = options.bus ?? null
  let service = options.service ?? null
  let closed = false
  let next_bus_attempt = 0
  let failures = 0
  const make_service = (connected) => {
    const portal_options = {
      bus: connected,
      env: (key) => read_var(ctx, options, key),
      ...(options.portal ?? {}),
    }
    return options.portal_factory ? options.portal_factory(portal_options) : create_portal(portal_options)
  }
  const ensure_bus = async () => {
    if (service !== null) return true
    if (now() < next_bus_attempt) return false
    const connected = bus ?? await attempt(() =>
      options.connect_bus ? options.connect_bus() : connect_bus({ unix_fd: true })
    )
    if (connected instanceof Error) {
      failures += 1
      next_bus_attempt = now() + retry_delay(failures)
      return false
    }
    bus = connected
    const created = make_service(connected)
    const started = await attempt(() => created.start())
    const owned = !(started instanceof Error) && (started?.code === 1 || started?.code === 4)
    if (!owned) {
      log(`start failed: ${started instanceof Error ? started.message : `name code ${started?.code}`}`)
      if (options.bus === undefined) await attempt(() => connected.close())
      bus = null
      failures += 1
      next_bus_attempt = now() + retry_delay(failures)
      return false
    }
    service = created
    failures = 0
    next_bus_attempt = 0
    return true
  }
  const tick = async () => {
    if (closed) return
    if (bus !== null && bus.connected === false) {
      await attempt(() => service?.stop()).catch(noop)
      if (options.bus === undefined) await attempt(() => bus?.close()).catch(noop)
      service = null
      bus = null
      next_bus_attempt = 0
    }
    if (service === null) await ensure_bus()
    if (bus !== null && typeof bus.pump === 'function') await attempt(() => bus.pump()).catch(noop)
  }
  const status = () => ({
    service: 'portal',
    connected: service !== null,
    name: PORTAL_NAME,
    owned: service?.owned === true,
  })
  const handle = {
    service: 'portal',
    get bus() {
      return bus
    },
    get closed() {
      return closed
    },
    status,
    tick,
    close: async () => {
      if (closed) return true
      closed = true
      if (service !== null) await attempt(() => service.stop()).catch(noop)
      if (bus !== null && typeof bus.close === 'function') await attempt(() => bus.close()).catch(noop)
      service = null
      bus = null
      return true
    },
  }
  await ensure_bus()
  if (typeof ctx.status === 'function') ctx.status(status().owned ? 'portal ready' : 'portal degraded: no bus')
  if (typeof ctx.ready === 'function') ctx.ready()
  return handle
}
export const run_portal = async (ctx = {}, options = {}) => {
  const deps = ctx.deps !== null && typeof ctx.deps === 'object' ? ctx.deps : {}
  const options_map = options !== undefined && options !== null && Object.keys(options).length > 0 ? options : deps
  const handle = await start_portal(ctx, options_map)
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
