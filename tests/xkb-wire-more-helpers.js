import { reader } from 'rt:x11/server/protocol/reader.js'
import { writer } from 'rt:x11/server/protocol/writer.js'
import { make_ctx } from 'rt:x11/server/ctx.js'
import { create_state } from '../src/server/state.js'
import { extension } from 'rt:x11/server/ext/xkb.js'
import { de_model } from './fixtures/xkb-de.js'

const the_client = (id = 0) => ({ id, little: true, sequence: 1, out: [], closed: false })

const request = (state, minor, body, client = the_client()) => {
  const ctx = make_ctx(state, client, { data: minor, seq: 1, r: reader(Uint8Array.from(body), true) }, {
    major: 128,
    version: [1, 0],
  })
  return { reply: extension.handle(ctx), client }
}

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const get_map_body = (full = 0xdf, partial = 0) => {
  const w = writer({ little: true })
  w.u16(0).u16(full).u16(partial)
  for (let index = 0; index < 18; index++) w.u8(0)
  return [...w.finish()]
}

const de_state = () => {
  const state = create_state()
  state.keymapModel = de_model()
  state.byName = new Map([['XKEYBOARD', { firstEvent: 93 }]])
  return state
}

const parse_types = (bytes, view) => {
  const types = []
  let offset = 40
  const count = bytes[15]
  for (let index = 0; index < count; index++) {
    const mask = bytes[offset]
    const realMods = bytes[offset + 1]
    const vmods = view.getUint16(offset + 2, true)
    const levels = bytes[offset + 4]
    const entries = bytes[offset + 5]
    const preserve = bytes[offset + 6]
    offset += 8
    const map = []
    for (let entry = 0; entry < entries; entry++) {
      map.push({
        active: bytes[offset],
        mask: bytes[offset + 1],
        level: bytes[offset + 2],
        realMods: bytes[offset + 3],
        vmods: view.getUint16(offset + 4, true),
      })
      offset += 8
    }
    const preserveEntries = []
    if (preserve === 1) {
      for (let entry = 0; entry < entries; entry++) {
        preserveEntries.push({
          mask: bytes[offset],
          realMods: bytes[offset + 1],
          vmods: view.getUint16(offset + 2, true),
        })
        offset += 4
      }
    }
    types.push({ mask, realMods, vmods, levels, entries: map, preserve: preserveEntries })
  }
  return { types, offset }
}

const parse_get_map = (bytes) => {
  const view = view_of(bytes)
  const nTypes = bytes[15]
  const nKeySyms = bytes[20]
  const firstKeySym = bytes[17]
  const totalSyms = view.getUint16(18, true)
  const nKeyActs = bytes[24]
  const totalActs = view.getUint16(22, true)
  const firstKeyAct = bytes[21]
  const type_parse = parse_types(bytes, view)
  const types = type_parse.types
  let offset = type_parse.offset
  const keys = new Map()
  for (let index = 0; index < nKeySyms; index++) {
    const code = firstKeySym + index
    const kt = [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]]
    const groupInfo = bytes[offset + 4]
    const width = bytes[offset + 5]
    const nSyms = view.getUint16(offset + 6, true)
    offset += 8
    const syms = []
    for (let sym = 0; sym < nSyms; sym++) {
      syms.push(view.getUint32(offset, true))
      offset += 4
    }
    keys.set(code, { kt, groupInfo, width, nSyms, syms })
  }
  const counts = []
  for (let index = 0; index < nKeyActs; index++) counts.push(bytes[offset + index])
  offset += nKeyActs
  offset += (4 - (offset & 3)) & 3
  const actions = new Map()
  for (let index = 0; index < nKeyActs; index++) {
    const count = counts[index]
    if (count === 0) continue
    const list = []
    for (let action = 0; action < count; action++) list.push(Uint8Array.from(bytes.subarray(offset, offset + 8)))
    offset += count * 8
    actions.set(firstKeyAct + index, list)
  }
  return { nTypes, types, totalSyms, totalActs, keys, actions, offset }
}

export { de_state, get_map_body, parse_get_map, parse_types, request, the_client, view_of }
