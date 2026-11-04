// outputs — RANDR replies in, panel records out. Pure byte parsing, ordering,
// per-output geometry and the strut values each panel claims.

import {
  concat, i16_at, query_extension, query_extension_reply, request, u16_at, u32, u8, u32_at,
} from 'rt:x11/wire.js'

const CONNECTED = 0
const RANDR_QUERY_VERSION = 0
const RANDR_SCREEN_RESOURCES = 25
const RANDR_OUTPUT_INFO = 9
const RANDR_CRTC_INFO = 20
const RANDR_OUTPUT_PRIMARY = 31
const RANDR_GET_MONITORS = 42
const RANDR_MINOR_MONITORS = 5
const REPLY_BYTES = 32
const MONITOR_BYTES = 24
const the_null = () => null

export const query_version_request = (opcode) =>
  request(opcode, RANDR_QUERY_VERSION, concat([u32(1), u32(RANDR_MINOR_MONITORS + 1)]))

export const screen_resources_request = (opcode, root) =>
  request(opcode, RANDR_SCREEN_RESOURCES, u32(root))

export const output_info_request = (opcode, output) =>
  request(opcode, RANDR_OUTPUT_INFO, concat([u32(output), u32(0)]))

export const crtc_info_request = (opcode, crtc) =>
  request(opcode, RANDR_CRTC_INFO, concat([u32(crtc), u32(0)]))

export const output_primary_request = (opcode, root) =>
  request(opcode, RANDR_OUTPUT_PRIMARY, u32(root))

export const monitors_request = (opcode, root) =>
  request(opcode, RANDR_GET_MONITORS, concat([u32(root), u8(1), Uint8Array.of(0, 0, 0)]))

const u32_list = (reply, at, count) =>
  Array.from({ length: count }, (_, index) => u32_at(reply, at + index * 4))

export const parse_screen_resources = (reply) => {
  const crtcs = u16_at(reply, 16)
  const outputs = u16_at(reply, 18)
  return {
    crtcs: u32_list(reply, REPLY_BYTES, crtcs),
    outputs: u32_list(reply, REPLY_BYTES + crtcs * 4, outputs),
  }
}

export const parse_output_info = (reply) => {
  const crtcs = u16_at(reply, 26)
  const modes = u16_at(reply, 28)
  const clones = u16_at(reply, 32)
  const name_length = u16_at(reply, 34)
  const name_at = 36 + (crtcs + modes + clones) * 4
  const name = new TextDecoder().decode(reply.subarray(name_at, name_at + name_length))
  return { crtc: u32_at(reply, 12), connection: reply[24], name }
}

export const parse_crtc_info = (reply) => ({
  status: reply[1],
  x: i16_at(reply, 12),
  y: i16_at(reply, 14),
  width: u16_at(reply, 16),
  height: u16_at(reply, 18),
})

export const parse_output_primary = (reply) => (reply === null ? 0 : u32_at(reply, 8))

export const parse_monitors = (reply) => {
  if (reply === null || reply === undefined) return []
  const count = u32_at(reply, 12)
  const monitors = []
  let at = REPLY_BYTES
  for (let index = 0; index < count; index++) {
    const outputs = u16_at(reply, at + 6)
    monitors.push({
      name_atom: u32_at(reply, at),
      primary: reply[at + 4] === 1,
      x: i16_at(reply, at + 8),
      y: i16_at(reply, at + 10),
      width: u16_at(reply, at + 12),
      height: u16_at(reply, at + 14),
      outputs: u32_list(reply, at + MONITOR_BYTES, outputs),
    })
    at += MONITOR_BYTES + outputs * 4
  }
  return monitors
}

const parse_version_minor = (reply) => (reply === null ? 0 : u32_at(reply, 12))

export const fallback_output = (screen = {}) => ({
  id: 0,
  name: 'root',
  x: 0,
  y: 0,
  width: Math.max(1, Number(screen.width) || 1),
  height: Math.max(1, Number(screen.height) || 1),
  primary: true,
})

export const primary_output_id = (primary_reply, monitors = [], outputs = []) => {
  const declared = parse_output_primary(primary_reply)
  if (declared !== 0) return declared
  const monitor = monitors.find((entry) => entry.primary)
  if (monitor !== undefined && monitor.outputs.length > 0) return monitor.outputs[0]
  return outputs[0] ?? 0
}

export const with_primary = (outputs, primary_id = 0) => {
  if (outputs.length === 0 || outputs.some((output) => output.primary)) return outputs
  const index = Math.max(0, outputs.findIndex((output) => output.id === primary_id))
  return outputs.map((output, at) => (at === index ? { ...output, primary: true } : output))
}

export const unique_outputs = (outputs) => {
  const by_rect = new Map()
  for (const output of outputs) {
    const key = `${output.x}:${output.y}:${output.width}:${output.height}`
    const held = by_rect.get(key)
    if (held === undefined || (output.primary && !held.primary)) by_rect.set(key, output)
  }
  return [...by_rect.values()]
}

const by_name = (left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)

export const order_outputs = (outputs) =>
  [...outputs].sort((left, right) =>
    Number(right.primary) - Number(left.primary) ||
    left.x - right.x ||
    left.y - right.y ||
    by_name(left, right))

const ask = (roundtrip, packet) => Promise.resolve().then(() => roundtrip(packet)).catch(the_null)

const output_record = async (roundtrip, opcode, id, primary) => {
  const info_reply = await ask(roundtrip, output_info_request(opcode, id))
  if (info_reply === null) return null
  const info = parse_output_info(info_reply)
  if (info.connection !== CONNECTED || info.crtc === 0) return null
  const crtc_reply = await ask(roundtrip, crtc_info_request(opcode, info.crtc))
  if (crtc_reply === null) return null
  const crtc = parse_crtc_info(crtc_reply)
  if (crtc.status !== 0 || crtc.width <= 0 || crtc.height <= 0) return null
  const name = info.name === '' ? `output-${id}` : info.name
  return { id, name, x: crtc.x, y: crtc.y, width: crtc.width, height: crtc.height, primary: id === primary }
}

export const collect_outputs = async ({ root, screen, roundtrip }) => {
  const extension_reply = await ask(roundtrip, query_extension('RANDR'))
  const extension = extension_reply === null ? { present: false } : query_extension_reply(extension_reply)
  if (!extension.present) return order_outputs([fallback_output(screen)])
  const opcode = extension.major
  const version_reply = await ask(roundtrip, query_version_request(opcode))
  const resources_reply = await ask(roundtrip, screen_resources_request(opcode, root))
  if (resources_reply === null) return order_outputs([fallback_output(screen)])
  const resources = parse_screen_resources(resources_reply)
  if (resources.outputs.length === 0) return order_outputs([fallback_output(screen)])
  const monitors = parse_version_minor(version_reply) >= RANDR_MINOR_MONITORS
    ? parse_monitors(await ask(roundtrip, monitors_request(opcode, root)))
    : []
  const primary = primary_output_id(
    await ask(roundtrip, output_primary_request(opcode, root)), monitors, resources.outputs,
  )
  const records = []
  for (const id of resources.outputs) records.push(await output_record(roundtrip, opcode, id, primary))
  const active = unique_outputs(records.filter((record) => record !== null))
  if (active.length === 0) return order_outputs([fallback_output(screen)])
  return order_outputs(with_primary(active, primary))
}

export const panel_geometry = (output, { height = 24, position = 'top', width = 0 } = {}) => {
  const output_width = Math.max(1, Number(output.width) || 1)
  const output_height = Math.max(1, Number(output.height) || 1)
  const panel_height = Math.max(1, Math.min(Number(height) || 1, output_height))
  const panel_width = Number(width) > 0 ? Math.min(Math.round(width), output_width) : output_width
  const y = position === 'bottom' ? output.y + output_height - panel_height : output.y
  return Object.freeze({ x: output.x, y, width: panel_width, height: panel_height })
}

export const strut_values = (geometry, position) => {
  const start = geometry.x
  const end = Math.max(start, start + geometry.width - 1)
  return position === 'bottom'
    ? [0, 0, 0, geometry.height, 0, 0, 0, 0, 0, 0, start, end]
    : [0, 0, geometry.height, 0, 0, 0, 0, 0, start, end, 0, 0]
}

export const strut_edges = (height, position) =>
  position === 'bottom' ? [0, 0, 0, height] : [0, 0, height, 0]
