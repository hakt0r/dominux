// card_wire — Pulse GET_CARD_INFO/GET_CARD_INFO_LIST reply payload encoders.

import { COMMAND_REPLY, INVALID_INDEX } from './constants.js'
import { create_writer } from './tagstruct.js'

const reply = (tag, build) => {
  const writer = create_writer()
  writer.u32(COMMAND_REPLY)
  writer.u32(tag)
  build(writer)
  return writer.bytes()
}

const count_of = (entries) => (Array.isArray(entries) ? entries.length : 0)
const PULSE_DIRECTION_OUTPUT = 1
const PULSE_DIRECTION_INPUT = 2
const pulse_direction = (direction) => {
  if (typeof direction === 'string') {
    return /^(output|out|playback)$/i.test(direction) ? PULSE_DIRECTION_OUTPUT : PULSE_DIRECTION_INPUT
  }
  return Number(direction) === 1 ? PULSE_DIRECTION_OUTPUT : PULSE_DIRECTION_INPUT
}

const put_card_profile = (writer, profile, version) => {
  writer.string(profile.name ?? '')
  writer.string(profile.description ?? '')
  writer.u32(count_of(profile.sinks))
  writer.u32(count_of(profile.sources))
  writer.u32(profile.priority ?? 0)
  if (version >= 29) writer.u32(profile.available === 1 ? 0 : 1)
}

const put_card_port = (writer, port, version) => {
  writer.string(port.name ?? '')
  writer.string(port.description ?? '')
  writer.u32(port.priority ?? 0)
  writer.u32(port.available ?? 2)
  writer.u8(pulse_direction(port.direction))
  writer.proplist(port.proplist ?? new Map())
  const profiles = Array.isArray(port.profiles) ? port.profiles : []
  writer.u32(profiles.length)
  for (const entry of profiles) writer.string(typeof entry === 'string' ? entry : entry.name ?? '')
  if (version >= 27) writer.s64(port.latency_offset ?? 0)
  if (version >= 34) {
    writer.string(port.availability_group ?? null)
    writer.u32(port.type ?? 0)
  }
}

const put_card_info = (writer, card, version) => {
  writer.u32(card.index)
  writer.string(card.name ?? '')
  writer.u32(card.module ?? INVALID_INDEX)
  writer.string(card.driver ?? 'dominux-audio')
  const profiles = Array.isArray(card.profiles) ? card.profiles : []
  writer.u32(profiles.length)
  for (const profile of profiles) put_card_profile(writer, profile, version)
  const active = profiles.find((entry) => entry.index === card.active_profile) ?? profiles[0] ?? null
  writer.string(active?.name ?? '')
  writer.proplist(card.proplist ?? new Map())
  if (version < 26) return
  const ports = Array.isArray(card.ports) ? card.ports : []
  writer.u32(ports.length)
  for (const port of ports) put_card_port(writer, port, version)
}

export const card_info_reply = (tag, card, version) =>
  reply(tag, (writer) => put_card_info(writer, card, version))

export const card_info_list_reply = (tag, cards, version) =>
  reply(tag, (writer) => {
    for (const card of cards) put_card_info(writer, card, version)
  })
