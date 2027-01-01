import { DXBT } from '../../../backend/bt.js'
import { create_native_l2cap_channel, open_native_l2cap } from '../l2cap.js'
import { AVCTP_PSM, AVRCP_EVENT, AVRCP_PLAY_STATUS_NAME } from './constants.js'
import { create_avrcp_controller } from './controller.js'
import { attempt, noop } from '../../../async.js'
import { normalize_address } from '../../address.js'
import { channel_wait } from '../native.js'
const make_channel = async (
  { channel_factory, native, address, address_type, now, timeout_ms, wait, security_level },
) => {
  if (typeof channel_factory === 'function') {
    const provided = await attempt(() => channel_factory({ address, address_type, psm: AVCTP_PSM }))
    if (provided instanceof Error) return provided
    if (provided !== null && provided !== undefined) return provided
  }
  if (native === null || native === undefined) return new Error('avrcp: native backend is unavailable')
  const fd = await open_native_l2cap({ native, address, address_type, psm: AVCTP_PSM, security_level })
  if (fd instanceof Error) return fd
  return create_native_l2cap_channel({ native, fd, now, timeout_ms, wait })
}
export const create_avrcp_host = (
  {
    native = null,
    media = null,
    now = Date.now,
    timeout_ms = 5000,
    wait = null,
    security_level = DXBT.SECURITY_MEDIUM,
    channel_factory = null,
  } = {},
) => {
  const connections = new Map()
  const await_result = async (promise, controller, pause) => {
    let settled = false
    let value = null
    promise.then((result) => {
      settled = true
      value = result
    })
    const deadline = Date.now() + Math.max(50, timeout_ms)
    while (!settled && Date.now() < deadline) {
      await Promise.resolve()
      if (settled) break
      await controller.tick(now())
      if (settled) break
      await pause(Math.max(1, deadline - Date.now()))
    }
    if (!settled) {
      await controller.tick(now() + timeout_ms)
      await Promise.resolve()
    }
    return value
  }
  const connect = async (input = {}) => {
    const address = normalize_address(input.address)
    if (address === null) return new Error('avrcp: invalid device address')
    if (connections.has(address)) return connections.get(address)
    const channel = await make_channel({
      channel_factory,
      native,
      address,
      address_type: input.address_type ?? 0,
      now,
      timeout_ms,
      wait,
      security_level,
    })
    if (channel instanceof Error) return channel
    const player = media !== null && typeof media.player_for === 'function' ? media.player_for(address) : null
    const pause = typeof wait === 'function' ? wait : channel_wait(channel)
    const controller = create_avrcp_controller({
      channel,
      now,
      timeout_ms,
      on_status: (status) => {
        if (player !== null) player.update({ status: AVRCP_PLAY_STATUS_NAME[status] ?? 'stopped' })
      },
      on_volume: (volume) => {
        if (media !== null && typeof media.set_transport_state === 'function') {
          const transport = media.transports_for(address)[0]
          if (transport !== undefined) transport.set_volume(volume)
        }
      },
      on_event: (event_id, notification) => {
        if (player === null) return
        if (event_id === AVRCP_EVENT.PLAYBACK_STATUS_CHANGED) {
          player.update({ status: AVRCP_PLAY_STATUS_NAME[notification.playback_status] ?? 'stopped' })
        }
      },
    })
    const unit = await await_result(controller.unit_info(), controller, pause)
    if (unit instanceof Error) {
      await attempt(() => controller.close()).catch(noop)
      return unit
    }
    await await_result(controller.register_notification(AVRCP_EVENT.PLAYBACK_STATUS_CHANGED), controller, pause)
    await await_result(controller.register_notification(AVRCP_EVENT.VOLUME_CHANGED), controller, pause)
    const connection = {
      address,
      channel,
      controller,
      unit,
      player,
      state: controller.state,
      play: () => controller.play(),
      pause: () => controller.pause(),
      stop: () => controller.stop(),
      next: () => controller.next(),
      previous: () => controller.previous(),
      volume_up: () => controller.volume_up(),
      volume_down: () => controller.volume_down(),
      set_absolute_volume: (volume) => controller.set_absolute_volume(volume),
      get_play_status: () => controller.get_play_status(),
      close: async () => {
        connections.delete(address)
        if (media !== null && typeof media.detach_avrcp === 'function') media.detach_avrcp(address)
        await attempt(() => controller.close()).catch(noop)
        return null
      },
    }
    connections.set(address, connection)
    if (media !== null && typeof media.attach_avrcp === 'function') media.attach_avrcp(address, controller)
    return connection
  }
  const disconnect = async (address) => {
    const normalized = normalize_address(address)
    const connection = connections.get(normalized)
    if (connection === undefined) return null
    return connection.close()
  }
  const disconnect_all = async () => {
    for (const connection of [...connections.values()]) await connection.close()
    return null
  }
  return {
    connect,
    disconnect,
    disconnect_all,
    connection: (address) => connections.get(normalize_address(address)) ?? null,
    connections: () => new Map(connections),
  }
}
