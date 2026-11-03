// core-fontset — XLFD font names, XFontStruct replies and text extents that
// Xlib's fontset loader can actually consume.

import { test, assert } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const text = new TextDecoder()
const encoder = new TextEncoder()
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const u16_at = (bytes, at) => view(bytes).getUint16(at, true)
const i16_at = (bytes, at) => view(bytes).getInt16(at, true)
const u32_at = (bytes, at) => view(bytes).getUint32(at, true)

const FONT = 0x300001
const CHAR_COUNT = 256

const name_body = (name) => {
  const bytes = [...encoder.encode(name)]
  return [...u16(bytes.length), 0, 0, ...bytes]
}

const list_body = (pattern, max = 100) => {
  const bytes = [...encoder.encode(pattern)]
  return [...u16(max), ...u16(bytes.length), ...bytes]
}

const open_font = (state, client, name, fid = FONT) =>
  send(state, client, request(CORE.OpenFont, 0, [...u32(fid), ...name_body(name)]))

const query_font = (state, client, fid = FONT) =>
  send(state, client, request(CORE.QueryFont, 0, [...u32(fid)])).bytes

const parse_strings = (bytes, count) => {
  const names = []
  let at = 32
  for (let index = 0; index < count; index++) {
    const length = bytes[at]
    names.push(text.decode(bytes.subarray(at + 1, at + 1 + length)))
    at += 1 + length
  }
  return names
}

const parse_properties = (bytes) => {
  const count = u16_at(bytes, 46)
  const properties = new Map()
  let at = 60
  for (let index = 0; index < count; index++) {
    properties.set(u32_at(bytes, at), u32_at(bytes, at + 4))
    at += 8
  }
  return properties
}

const split_replies = (bytes) => {
  const parts = []
  let at = 0
  while (at < bytes.length) {
    const total = 32 + u32_at(bytes, at + 4) * 4
    parts.push(bytes.subarray(at, at + total))
    at += total
  }
  return parts
}

await test('QueryFont reports a complete XFontStruct with charset properties', () => {
  const { state, client } = open_client()
  open_font(state, client, 'fixed')
  const bytes = query_font(state, client)

  assert.equal(bytes[0], 1, 'QueryFont replies')
  assert.equal(u32_at(bytes, 4), bytes.length / 4 - 8, 'length covers the payload')
  assert.equal(i16_at(bytes, 10), 7, 'min bounds right bearing')
  assert.equal(i16_at(bytes, 12), 8, 'min bounds character width')
  assert.equal(i16_at(bytes, 14), 11, 'min bounds ascent')
  assert.equal(i16_at(bytes, 16), 3, 'min bounds descent')
  assert.equal(u16_at(bytes, 40), 0, 'first character')
  assert.equal(u16_at(bytes, 42), 255, 'last character')
  assert.equal(u16_at(bytes, 44), 0, 'default character')
  assert.equal(bytes[48], 0, 'left-to-right drawing')
  assert.equal(bytes[49], 0, 'min byte1')
  assert.equal(bytes[50], 0, 'max byte1')
  assert.equal(bytes[51], 0, 'not all chars exist')
  assert.equal(i16_at(bytes, 52), 11, 'font ascent')
  assert.equal(i16_at(bytes, 54), 3, 'font descent')
  assert.equal(u32_at(bytes, 56), CHAR_COUNT, 'char-info count')

  const properties = parse_properties(bytes)
  assert.equal(state.atoms.name(properties.get(state.atoms.intern('CHARSET_REGISTRY'))), 'ISO8859')
  assert.equal(state.atoms.name(properties.get(state.atoms.intern('CHARSET_ENCODING'))), '1')
  assert.equal(
    state.atoms.name(properties.get(state.atoms.intern('FONT'))),
    '-misc-fixed-medium-r-normal--13-120-75-75-c-80-iso8859-1',
  )

  const infos = 60 + properties.size * 8
  assert.equal(bytes.length, infos + CHAR_COUNT * 12, 'char infos end at the reply boundary')
  assert.equal(i16_at(bytes, infos + 2), 7, 'first char right bearing')
  assert.equal(i16_at(bytes, infos + 4), 8, 'first char width')
})

await test('ListFonts advertises ISO8859-1 and ISO10646-1 XLFD variants', () => {
  const { state, client } = open_client()
  const bytes = send(state, client, request(CORE.ListFonts, 0, list_body('-misc-fixed-*'))).bytes
  const names = parse_strings(bytes, u16_at(bytes, 8))
  assert.ok(names.includes('-misc-fixed-medium-r-normal--13-120-75-75-c-80-iso8859-1'))
  assert.ok(names.includes('-misc-fixed-medium-r-normal--13-120-75-75-c-80-iso10646-1'))
  assert.ok(names.includes('-misc-fixed-medium-r-normal--15-140-75-75-c-90-iso8859-1'))
  assert.equal(names.includes('fixed'), false, 'the bare alias does not match the XLFD pattern')
})

await test('ListFontsWithInfo returns one XFontStruct per font and a terminator', () => {
  const { state, client } = open_client()
  const bytes = send(state, client, request(CORE.ListFontsWithInfo, 0, list_body('*'))).bytes
  const replies = split_replies(bytes)
  assert.ok(replies.length > 1, 'at least one font plus the terminator')

  const terminator = replies.at(-1)
  assert.equal(terminator[1], 0, 'the final reply has a zero name length')
  assert.equal(u32_at(terminator, 4), 0, 'the terminator carries no payload')

  const fonts = replies.slice(0, -1).map((reply) => {
    const properties = u16_at(reply, 46)
    const length = reply[1]
    const name = text.decode(reply.subarray(60 + properties * 8, 60 + properties * 8 + length))
    return { name, properties, ascent: i16_at(reply, 52), descent: i16_at(reply, 54) }
  })
  assert.ok(fonts.some((font) => font.name === 'fixed'))
  assert.ok(fonts.some((font) => font.name.endsWith('iso10646-1')))
  assert.ok(fonts.every((font) => font.properties > 0 && font.ascent === 11 && font.descent === 3))
})

await test('OpenFont accepts an advertised XLFD name with the same metrics', () => {
  const { state, client } = open_client()
  const name = '-misc-fixed-medium-r-normal--13-120-75-75-c-80-iso8859-1'
  assert.equal(open_font(state, client, name), null)
  const bytes = query_font(state, client)
  assert.equal(i16_at(bytes, 52), 11)
  const properties = parse_properties(bytes)
  assert.equal(state.atoms.name(properties.get(state.atoms.intern('FONT'))), name)
})

await test('QueryTextExtents counts CHAR2B pairs, padding and odd lengths', () => {
  const { state, client } = open_client()
  open_font(state, client, 'fixed')

  const even = [...u32(FONT), 0x00, 0x41, 0x00, 0x42]
  const evenReply = send(state, client, request(CORE.QueryTextExtents, 0, even)).bytes
  assert.equal(i16_at(evenReply, 8), 11, 'font ascent')
  assert.equal(i16_at(evenReply, 10), 3, 'font descent')
  assert.equal(i16_at(evenReply, 12), 11, 'overall ascent')
  assert.equal(i16_at(evenReply, 14), 3, 'overall descent')
  assert.equal(view(evenReply).getInt32(16, true), 16, 'two 8px cells')
  assert.equal(view(evenReply).getInt32(20, true), 0, 'overall left')
  assert.equal(view(evenReply).getInt32(24, true), 16, 'overall right')

  const odd = [...u32(FONT), 0x00, 0x41, 0x00, 0x42, 0x00, 0x43]
  const oddReply = send(state, client, request(CORE.QueryTextExtents, 1, odd)).bytes
  assert.equal(view(oddReply).getInt32(16, true), 24, 'three 8px cells, padding excluded')
})
