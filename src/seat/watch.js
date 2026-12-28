import { is_card_path } from './model.js'
import { DEFAULT_SEAT } from './udev.js'
import { discover_devices } from './discovery.js'
import { create_uevent_listener, is_device_uevent } from './netlink.js'
import { create_libc_transport } from './netlink-libc.js'
import { the_error } from '../async.js'
export { is_device_uevent }
const as_list = (value) => {
  if (Array.isArray(value)) return value
  if (value === null || value === undefined || value === '') return []
  return String(value).split(',').map((entry) => entry.trim()).filter(Boolean)
}
export const server_seat_config = (config = {}) => {
  const seat = typeof config.seat === 'string' && config.seat !== '' ? config.seat : DEFAULT_SEAT
  const cardPaths = [...(typeof config.card === 'string' ? [config.card] : []), ...as_list(config.cards)].filter(
    is_card_path,
  )
  const entries = as_list(config.input ?? config.inputs),
    paths = [...new Set(entries.filter((entry) => entry.startsWith('/')))]
  const names = [...new Set(entries.filter((entry) => !entry.startsWith('/')))]
  return {
    seats: {
      [seat]: {
        inputs: { seat, paths, names },
        cards: [...new Set(cardPaths)].map((path) => ({ path, connectors: [], shared: false })),
      },
    },
  }
}
export const discover_seat_scope = async (config, options = {}) => {
  const result = await discover_devices(config, options).catch(the_error)
  if (result instanceof Error) return { ok: false, errors: [result.message] }
  if (!result.ok) return result
  return { ok: true, seats: result.seats, discovered: result.discovered, logind: result.logind }
}
export const create_seat_watcher = (
  {
    config,
    transport = null,
    read_udev,
    read_sysfs,
    read_logind,
    on_change = null,
    on_error = null,
    log = null,
    window_ms,
    now = Date.now,
    max_messages = 16,
  } = {},
) => {
  const reader_options = {}
  if (read_udev !== undefined) reader_options.read_udev = read_udev
  if (read_sysfs !== undefined) reader_options.read_sysfs = read_sysfs
  if (read_logind !== undefined) reader_options.read_logind = read_logind
  let current = null
  let reported = null
  const report = (error) => {
    const message = error instanceof Error ? error.message : String(error)
    if (message !== reported && typeof log === 'function') log(message)
    reported = message
    if (typeof on_error === 'function') on_error(error)
    return null
  }
  const refresh = async (events = []) => {
    const result = await discover_devices(config, reader_options).catch(the_error)
    if (result instanceof Error) {
      report(result)
      return result
    }
    if (!result.ok) {
      report(new Error((result.errors ?? ['seat discovery failed']).join('; ')))
      return result
    }
    current = result
    if (typeof on_change === 'function') {
      const changed = await Promise.resolve().then(() => on_change(result, events)).catch(the_error)
      if (changed instanceof Error) report(changed)
    }
    return result
  }
  const listener = create_uevent_listener({
    transport: transport ?? create_libc_transport(),
    on_events: (events) => refresh(events),
    on_error: report,
    now,
    max_messages,
    ...(window_ms === undefined ? {} : { window_ms }),
  })
  const start = async () => {
    const opened = await listener.start()
    if (!opened.ok) return opened
    const result = await refresh([])
    if (result instanceof Error) return { ok: false, fd: opened.fd, errors: [result.message] }
    if (!result.ok) return { ok: false, fd: opened.fd, errors: result.errors ?? ['seat discovery failed'] }
    return { ok: true, fd: opened.fd, result }
  }
  return {
    start,
    refresh,
    tick: (at) => listener.pump(at),
    wait_ms: (at) => listener.wait_ms(at),
    stop: () => listener.stop(),
    fd: () => listener.fd(),
    current: () => current,
    seats: () => current?.seats ?? {},
  }
}
