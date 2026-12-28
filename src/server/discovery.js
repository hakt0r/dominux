// discovery — the server's live seat-device watcher: netlink uevents rescan
// sysfs/udev ID_SEAT ownership without blocking the render loop.

import { DEFAULT_SEAT } from '../seat/udev.js'
import { create_seat_watcher, server_seat_config } from '../seat/watch.js'

const the_error = (error) => error

const seat_of = (config) =>
  typeof config.seat === 'string' && config.seat !== '' ? config.seat : DEFAULT_SEAT

export const start_seat_discovery = async (state, config, options = {}) => {
  const seat = seat_of(config)
  const watcher = create_seat_watcher({
    config: server_seat_config(config),
    ...options,
    on_change: async (result, events) => {
      state.seatDevices = result.seats[seat] ?? null
      state.seatDiscoveryResult = result
      if (typeof options.on_change === 'function') await options.on_change(result, events)
    },
  })
  const started = await watcher.start().catch(the_error)
  if (started instanceof Error || !started?.ok) {
    await watcher.stop().catch(() => null)
    const message = started instanceof Error ? started.message : (started?.errors ?? ['seat discovery unavailable']).join('; ')
    if (typeof options.log === 'function') options.log(message)
    return null
  }
  state.seatDiscovery = watcher
  return watcher
}

export const stop_seat_discovery = async (state) => {
  const watcher = state?.seatDiscovery ?? null
  if (watcher === null || typeof watcher.stop !== 'function') return null
  state.seatDiscovery = null
  await Promise.resolve().then(() => watcher.stop()).catch(the_error)
  return null
}

export const seat_discovery_wait = (state, now = Date.now()) => {
  const watcher = state?.seatDiscovery ?? null
  if (watcher === null || typeof watcher.wait_ms !== 'function') return null
  return watcher.wait_ms(now)
}

export const tick_seat_discovery = async (state, now = Date.now()) => {
  const watcher = state?.seatDiscovery ?? null
  if (watcher === null || typeof watcher.tick !== 'function') return null
  return Promise.resolve().then(() => watcher.tick(now)).catch(the_error)
}
