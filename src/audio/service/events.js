// events — Pulse subscription masks, event encoding and per-client fanout.

import {
  COMMAND_SUBSCRIBE_EVENT,
  INVALID_INDEX,
  SUBSCRIPTION_EVENT_FACILITY_MASK,
  SUBSCRIPTION_MASK_ALL,
} from '../pulse/constants.js'
import { create_writer } from '../pulse/tagstruct.js'

const FACILITY_MAX = 9
const TAG_NONE = INVALID_INDEX

export const valid_subscription_mask = (mask) =>
  Number.isInteger(mask) && mask >= 0 && (mask & ~SUBSCRIPTION_MASK_ALL) === 0

export const facility_mask = (facility) =>
  Number.isInteger(facility) && facility >= 0 && facility <= FACILITY_MAX ? 1 << facility : 0

export const encode_subscription_event = (event, index) => {
  const writer = create_writer()
  writer.u32(COMMAND_SUBSCRIBE_EVENT)
  writer.u32(TAG_NONE)
  writer.u32(event)
  writer.u32(index)
  return writer.bytes()
}

export const set_subscription = (client, mask) => {
  if (client === null || client === undefined) return new Error('audio: client not found')
  if (!valid_subscription_mask(mask)) return new Error('audio: invalid subscription mask')
  client.subscription_mask = mask
  return mask
}

export const emit_event = (state, event, index) => {
  const payload = encode_subscription_event(event, index)
  if (payload instanceof Error) return payload
  const mask = facility_mask(event & SUBSCRIPTION_EVENT_FACILITY_MASK)
  let delivered = 0
  for (const client of state.clients.values()) {
    if ((client.subscription_mask & mask) === 0) continue
    const session = client.session
    if (session === null || session === undefined || session.phase !== 'ready') continue
    if (typeof session.queue_payload !== 'function') continue
    session.queue_payload(payload)
    delivered += 1
  }
  return delivered
}

export const emit_facility = (state, facility, type, index) =>
  emit_event(state, (facility | type) >>> 0, index)

export const subscription_snapshot = (state) =>
  Object.fromEntries([...state.clients.values()].map((client) => [String(client.index), client.subscription_mask]))
