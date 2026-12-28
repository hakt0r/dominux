import { attempt } from '../../async.js'
import { pump_streams } from './pump.js'
import { control_socket_tick, stop_control_socket } from './control_socket.js'
import { sync_engine_state } from './devices.js'
import { tick as tick_pw_server } from '../pw/server.js'
import {
  accept_connections,
  cleanup_connection,
  flush_connections,
  read_connections,
  reap_connections,
} from './connections.js'
import { abortable, delay } from '../time.js'
const drain_engine_events = async (service) => {
  const engine = service.engine
  let list = []
  if (typeof engine.events === 'function') {
    const value = await attempt(() => engine.events())
    if (Array.isArray(value)) list = value
  } else if (typeof engine.dispatch === 'function') {
    await attempt(() => engine.dispatch(0))
  }
  if (list.length === 0) return false
  let refresh = false
  for (const event of list) {
    if (event.kind === 4) service.state.stats.xruns += 1
    if (event.kind >= 5 && event.kind <= 8) refresh = true
  }
  if (refresh) await sync_engine_state(service)
  return refresh
}
const tick_hotplug = async (service) => {
  const hotplug = service.hotplug
  if (hotplug === null || hotplug === undefined || typeof hotplug.poll !== 'function') return
  await attempt(() => hotplug.poll(service, service.now()))
}
const tick_pipewire = async (service, counts) => {
  if (service.pw === null || service.pw === undefined) return
  await attempt(() => tick_pw_server(service.pw, counts))
}
export const tick = async (service) => {
  if (service.stopped) {
    return { accepted: 0, read_bytes: 0, frames: 0, written: 0, closed: 0, active: false }
  }
  const counts = { accepted: 0, read_bytes: 0, frames: 0, written: 0, closed: 0 }
  await accept_connections(service, counts)
  await read_connections(service, counts)
  await control_socket_tick(service, counts)
  await drain_engine_events(service)
  await pump_streams(service, counts)
  await tick_hotplug(service)
  if (typeof service.suspend_idle === 'function') await service.suspend_idle(service.now())
  await tick_pipewire(service, counts)
  await flush_connections(service, counts)
  await reap_connections(service, counts)
  counts.active = counts.accepted > 0 || counts.read_bytes > 0 || counts.frames > 0 ||
    counts.written > 0 || counts.closed > 0
  return counts
}
const wait_tick = async (service, signal) => {
  if (signal?.aborted === true || service.stopped) return
  const poll = typeof service.transport.poll === 'function'
    ? attempt(() => service.transport.poll(service.poll_ms))
    : delay(service.poll_ms)
  await abortable(poll, signal)
}
export const stop_service = async (service) => {
  if (service.stopped) return
  service.stopped = true
  await stop_control_socket(service)
  for (const listener of service.listeners) {
    const close = service.transport.close_listener
    if (typeof close !== 'function') continue
    await attempt(() => close(listener.id))
  }
  for (const record of [...service.connections]) {
    await cleanup_connection(service, record, new Error('audio: service stopped'))
  }
  if (service.bt_audio !== undefined && service.bt_audio !== null && typeof service.bt_audio.stop === 'function') {
    await attempt(() => service.bt_audio.stop())
  }
  if (typeof service.engine.stop === 'function') await attempt(() => service.engine.stop())
}
export const run_loop = async (service, signal) => {
  while (!service.stopped && signal?.aborted !== true) {
    const counts = await tick(service)
    if (counts.active === false) await wait_tick(service, signal)
    await delay(0)
  }
  await stop_service(service)
}
