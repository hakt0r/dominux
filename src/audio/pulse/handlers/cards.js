// cards handlers — card info/list, profile switching and sink/source port selection.

import {
  ERROR_INVALID,
  ERROR_NOENTITY,
  INVALID_INDEX,
  SUBSCRIPTION_EVENT_CARD,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_SINK,
  SUBSCRIPTION_EVENT_SOURCE,
} from '../constants.js'
import {
  command_error,
  command_error_of,
  protocol_error,
  read_request,
  reply_result,
} from '../request.js'
import { card_info_list_reply, card_info_reply } from '../card_wire.js'
import { simple_ack } from '../serialize.js'
import { emit_facility } from '../../service/events.js'
import {
  find_card,
  find_card_by_name,
  find_card_port,
  find_card_profile,
} from '../../service/cards.js'
import {
  find_sink,
  find_sink_by_name,
  find_source,
  find_source_by_name,
} from '../../service/state.js'

const mark_dirty = (context) => {
  if (context.service !== undefined && context.service !== null) context.service.state_dirty = true
}

const resolve_card = (state, index, name) => {
  if ((index !== INVALID_INDEX) === (name !== null)) return new Error('audio: invalid card selector')
  if (index !== INVALID_INDEX) {
    const card = find_card(state, index)
    return card === null ? new Error('audio: card not found') : card
  }
  const card = find_card_by_name(state, name)
  return card === null ? new Error('audio: card not found') : card
}

const resolve_endpoint = (state, kind, index, name) => {
  if ((index !== INVALID_INDEX) === (name !== null)) return new Error('audio: invalid endpoint selector')
  if (index !== INVALID_INDEX) {
    const record = kind === 'sink' ? find_sink(state, index) : find_source(state, index)
    return record === null ? new Error('audio: endpoint not found') : record
  }
  const record = kind === 'sink' ? find_sink_by_name(state, name) : find_source_by_name(state, name)
  return record === null ? new Error('audio: endpoint not found') : record
}

export const get_card_info = (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'string'])
  if (!parsed.ok) return protocol_error()
  const [index, name] = parsed.values
  const card = resolve_card(context.state, index, name === '' ? null : name)
  if (card instanceof Error) return command_error(
    /selector/.test(card.message) ? ERROR_INVALID : ERROR_NOENTITY,
  )
  return reply_result(card_info_reply(tag, card, context.session.version))
}

export const get_card_info_list = (context, reader, tag) => {
  const parsed = read_request(reader, [])
  if (!parsed.ok) return protocol_error()
  const cards = [...context.state.cards.values()].sort((left, right) => left.index - right.index)
  return reply_result(card_info_list_reply(tag, cards, context.session.version))
}

export const set_card_profile = async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'string', 'string'])
  if (!parsed.ok) return protocol_error()
  const [index, name, profile_name] = parsed.values
  if (profile_name === null || profile_name === '') return command_error(ERROR_INVALID)
  const card = resolve_card(context.state, index, name === '' ? null : name)
  if (card instanceof Error) return command_error(
    /selector/.test(card.message) ? ERROR_INVALID : ERROR_NOENTITY,
  )
  const profile = find_card_profile(card, profile_name)
  if (profile === null) return command_error(ERROR_NOENTITY)
  const result = await Promise.resolve()
    .then(() => context.engine.set_profile(card.device_id, profile.index))
    .catch((error) => error)
  if (result instanceof Error) return command_error_of(result)
  card.active_profile = profile.index
  mark_dirty(context)
  emit_facility(context.state, SUBSCRIPTION_EVENT_CARD, SUBSCRIPTION_EVENT_CHANGE, card.index)
  return reply_result(simple_ack(tag))
}

const set_endpoint_port = (kind) => async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'string', 'string'])
  if (!parsed.ok) return protocol_error()
  const [index, name, port_name] = parsed.values
  if (port_name === null || port_name === '') return command_error(ERROR_INVALID)
  const record = resolve_endpoint(context.state, kind, index, name === '' ? null : name)
  if (record instanceof Error) return command_error(
    /selector/.test(record.message) ? ERROR_INVALID : ERROR_NOENTITY,
  )
  const port = (record.ports ?? []).find((entry) => entry.name === port_name) ?? null
  if (port === null) return command_error(ERROR_NOENTITY)
  const card = record.card === INVALID_INDEX ? null : find_card(context.state, record.card)
  const card_port = card === null ? null : find_card_port(card, port_name)
  const direction = Number.isInteger(port.engine_direction)
    ? port.engine_direction
    : (port.direction === 1 ? DXA_PLAYBACK : DXA_CAPTURE)
  const result = await Promise.resolve()
    .then(() => context.engine.set_port(record.device, direction, port.index))
    .catch((error) => error)
  if (result instanceof Error) return command_error_of(result)
  for (const entry of record.ports ?? []) {
    if (entry.direction === port.direction) entry.active = entry.index === port.index
  }
  record.active_port = port.name
  if (card !== null && card_port !== null) {
    for (const entry of card.ports) {
      if (entry.direction === card_port.direction) entry.active = entry.index === card_port.index
    }
    emit_facility(context.state, SUBSCRIPTION_EVENT_CARD, SUBSCRIPTION_EVENT_CHANGE, card.index)
  }
  const facility = kind === 'sink' ? SUBSCRIPTION_EVENT_SINK : SUBSCRIPTION_EVENT_SOURCE
  mark_dirty(context)
  emit_facility(context.state, facility, SUBSCRIPTION_EVENT_CHANGE, record.index)
  return reply_result(simple_ack(tag))
}

const DXA_PLAYBACK = 1
const DXA_CAPTURE = 2

export const set_sink_port = set_endpoint_port('sink')
export const set_source_port = set_endpoint_port('source')
