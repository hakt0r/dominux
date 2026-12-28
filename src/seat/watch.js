// watch — live seat discovery: netlink uevents debounce into a sysfs/udev
// rescan through the pure discovery module.

import { is_card_path } from './model.js'
import { DEFAULT_SEAT } from './udev.js'
import { discover_devices } from './discovery.js'
import { create_uevent_listener, is_device_uevent } from './netlink.js'
import { create_libc_transport } from './netlink-libc.js'

export { is_device_uevent }

const the_error = (error) => error
const as_list = (value) => {
  if (Array.isArray(value)) return value
  if (value === null || value === undefined || value === '') return []
  return String(value).split(',').map((entry) => entry.trim()).filter(Boolean)
}
const split_inputs = (value) => {
  const paths = []
  const names = []
  for (const entry of as_list(value)) {
    if (entry.startsWith('/')) paths.push(entry)
    else names.push(entry)
  }
  return { paths, names }
}

export const server_seat_config = (config = {}) => {
  const seat = typeof config.seat === 'string' && config.seat !== '' ? config.seat : DEFAULT_SEAT
  const cardPaths = [
    ...(typeof config.card === 'string' ? [config.card] : []),
    ...as_list(config.cards),
  ].filter((path) => is_card_path(path))
  const inputs = split_inputs(config.input ?? config.inputs)
  const cards = [...new Set(cardPaths)].map((path) => ({ path, connectors: [], shared: false }))
  return {
    seats: {
      [seat]: {
        inputs: { seat, paths: [...new Set(inputs.paths)], names: [...new Set(inputs.names)] },
        cards,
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

export const create_seat_watcher = ({
  config,
  transport = null,
  read_udev = undefined,
  read_sysfs = undefined,
  read_logind = undefined,
  on_change = null,
  on_error = null,
  log = null,
  window_ms = undefined,
  now = Date.now,
  max_messages = 16,
} = {}) => {
  const reader_options = {
    ...(read_udev === undefined ? {} : { read_udev }),
    ...(read_sysfs === undefined ? {} : { read_sysfs }),
    ...(read_logind === undefined ? {} : { read_logind }),
  }
  const session_transport = transport ?? create_libc_transport()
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
    transport: session_transport,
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
