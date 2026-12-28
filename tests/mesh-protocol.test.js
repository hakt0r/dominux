import { assert, test } from 'test:runner'
import {
  auth,
  CAPABILITIES,
  challenge,
  clipboard_data,
  clipboard_offer,
  clipboard_request,
  ENCODING_DEFLATE_RAW,
  ENCODING_RAW,
  error_message,
  frame,
  FRAME_FORMATS,
  frame_payload_bytes,
  hello,
  input,
  INPUT_KINDS,
  message_type_name,
  MESSAGE_TYPES,
  paint_ack,
  parse_message,
  ping,
  pong,
  PROTOCOL_VERSION,
  SELECTIONS,
  subscribe,
  TEXT_MIMES,
  TYPE_NAMES,
  unsubscribe,
  validate_frame_meta,
  validate_input,
  validate_window_meta,
  welcome,
  window_ack,
  window_list,
  window_message,
} from '../src/mesh/protocol.js'
import { decode_frame, encode_frame } from '../src/mesh/wire.js'

const WINDOW = 'desktop-a/1/0x400001'
const OTHER = 'desktop-a/1/0x400002'

const meta = (overrides = {}) => ({
  window: WINDOW,
  title: 'Terminal',
  class: ['xterm', 'XTerm'],
  geometry: { x: 100, y: 80, width: 800, height: 600, border: 0 },
  override_redirect: false,
  transient_for: null,
  wm_type: 'normal',
  size_hints: { min_w: 0, min_h: 0, max_w: 0, max_h: 0 },
  parent: null,
  ...overrides,
})

const roundtrip = (message) => {
  const encoded = encode_frame({
    type: message.type,
    metadata: message.metadata,
    payload: message.payload,
    encoding: message.encoding,
  })
  assert.ok(encoded.ok, `encode failed: ${encoded.errors?.join('; ')}`)
  const decoded = decode_frame(encoded.bytes)
  assert.ok(decoded.ok, `decode failed: ${decoded.errors?.join('; ')}`)
  const parsed = parse_message(decoded.frame)
  assert.ok(parsed.ok, `parse failed: ${parsed.errors?.join('; ')}`)
  return parsed.message
}

await test('message type ids are unique and named', () => {
  const values = Object.values(MESSAGE_TYPES)
  assert.equal(new Set(values).size, values.length)
  assert.equal(Object.keys(MESSAGE_TYPES).length, Object.keys(TYPE_NAMES).length)
  assert.equal(message_type_name(MESSAGE_TYPES.FRAME), 'FRAME')
  assert.equal(message_type_name(999), null)
  assert.equal(PROTOCOL_VERSION, 1)
  assert.deepEqual([...CAPABILITIES], ['dirty', 'deflate-raw', 'clipboard'])
  assert.deepEqual([...FRAME_FORMATS], ['bgra8888', 'bgrx8888'])
  assert.deepEqual([...INPUT_KINDS], ['motion', 'button', 'key', 'scroll', 'focus'])
  assert.deepEqual([...SELECTIONS], ['CLIPBOARD', 'PRIMARY'])
  assert.ok(TEXT_MIMES.includes('UTF8_STRING'))
})

await test('WindowMeta validates and normalizes defaults', () => {
  const full = validate_window_meta(meta({ transient_for: OTHER, parent: OTHER }))
  assert.ok(full.ok)
  assert.equal(full.window.window, WINDOW)
  assert.deepEqual(full.window.class, ['xterm', 'XTerm'])
  assert.equal(full.window.geometry.width, 800)
  const minimal = validate_window_meta({ window: WINDOW, geometry: { x: 0, y: 0, width: 10, height: 20, border: 1 } })
  assert.ok(minimal.ok)
  assert.equal(minimal.window.title, '')
  assert.deepEqual(minimal.window.class, ['', ''])
  assert.equal(minimal.window.wm_type, 'normal')
  assert.equal(minimal.window.transient_for, null)
  assert.equal(minimal.window.size_hints.max_w, 0)
})

await test('WindowMeta rejects bad window ids, geometry and hints', () => {
  assert.equal(validate_window_meta(null).ok, false)
  const bad = validate_window_meta(meta({
    window: 'not-a-window',
    title: 4,
    class: ['one'],
    geometry: { x: 0.5, y: 0, width: 0, height: -1, border: -1 },
    override_redirect: 'yes',
    transient_for: 'nope',
    wm_type: '',
    size_hints: { min_w: -1, min_h: 0, max_w: -2, max_h: 4 },
    parent: 'bad',
  }))
  assert.equal(bad.ok, false)
  for (
    const needle of [
      'window',
      'title',
      'class',
      'geometry.x',
      'geometry.width',
      'geometry.height',
      'geometry.border',
      'override_redirect',
      'transient_for',
      'wm_type',
      'size_hints.min_w',
      'size_hints.max_w',
      'parent',
    ]
  ) {
    assert.ok(bad.errors.some((error) => error.includes(needle)), `${needle} error present`)
  }
})

await test('handshake and control messages round-trip', () => {
  assert.deepEqual(roundtrip(hello({ id: 'desktop-a', display: ':1', nonce: 'cnonce', caps: CAPABILITIES })).metadata, {
    proto: 1,
    id: 'desktop-a',
    display: ':1',
    nonce: 'cnonce',
    caps: [...CAPABILITIES],
  })
  assert.deepEqual(roundtrip(challenge({ nonce: 'snonce', proof: 'ab' })).metadata, { nonce: 'snonce', proof: 'ab' })
  assert.deepEqual(roundtrip(auth({ nonce: 'snonce', proof: 'cd' })).metadata, { nonce: 'snonce', proof: 'cd' })
  assert.deepEqual(roundtrip(welcome({ id: 'laptop', display: ':1', caps: ['dirty'] })).metadata, {
    proto: 1,
    id: 'laptop',
    display: ':1',
    caps: ['dirty'],
  })
  assert.deepEqual(roundtrip(error_message({ code: 'bad', message: 'nope' })).metadata, {
    code: 'bad',
    message: 'nope',
  })
  assert.deepEqual(roundtrip(error_message({ message: 'nope' })).metadata, { code: 'error', message: 'nope' })
  assert.deepEqual(roundtrip(ping({ id: 5 })).metadata, { id: 5 })
  assert.deepEqual(roundtrip(pong()).metadata, { id: 0 })
})

await test('window list and window change messages validate their WindowMeta', () => {
  const list = roundtrip(window_list({ windows: [meta(), meta({ window: OTHER, override_redirect: true })] }))
  assert.equal(list.metadata.windows.length, 2)
  assert.equal(list.metadata.windows[1].override_redirect, true)
  const change = roundtrip(window_message({ action: 'add', window: meta() }))
  assert.equal(change.metadata.action, 'add')
  const bad = parse_message(window_message({ action: 'move', window: { window: 'bad' } }))
  assert.equal(bad.ok, false)
  const bad_list = parse_message(
    window_list({ windows: [meta({ geometry: { x: 0, y: 0, width: 1, height: 1, border: 0 } }), { window: 'bad' }] }),
  )
  assert.equal(bad_list.ok, false)
  assert.ok(bad_list.errors[0].includes('windows[1]'))
})

await test('subscribe and unsubscribe round-trip with defaults', () => {
  const sub = roundtrip(subscribe({ window: WINDOW, clipboard: true }))
  assert.deepEqual(sub.metadata, { window: WINDOW, mode: 'mirror', clipboard: true })
  assert.deepEqual(roundtrip(unsubscribe({ window: WINDOW })).metadata, { window: WINDOW })
  assert.equal(parse_message(subscribe({ window: '', mode: 'mirror' })).ok, false)
  assert.equal(parse_message(subscribe({ window: WINDOW, mode: 'share' })).ok, false)
  assert.equal(parse_message(unsubscribe({ window: WINDOW, extra: 1 })).ok, true)
})

await test('frame metadata round-trips and validates rect bounds', () => {
  assert.equal(frame_payload_bytes([{ x: 0, y: 0, w: 2, h: 3 }, { x: 1, y: 1, w: 1, h: 1 }]), (6 + 1) * 4)
  const payload = new Uint8Array(12 * 4).fill(0x7f)
  const full = roundtrip(frame({ window: WINDOW, serial: 3, width: 4, height: 3, full: true, payload }))
  assert.equal(full.metadata.full, true)
  assert.deepEqual(full.metadata.rects, [{ x: 0, y: 0, w: 4, h: 3 }])
  assert.equal(full.metadata.format, 'bgra8888')
  assert.equal(full.payload.length, 48)
  assert.equal(validate_frame_meta({ window: WINDOW, serial: 0, width: 4, height: 4, rects: [] }).ok, true)
  assert.equal(
    validate_frame_meta({ window: WINDOW, serial: 0, width: 4, height: 4, rects: [{ x: 3, y: 0, w: 2, h: 1 }] }).ok,
    false,
  )
  assert.equal(validate_frame_meta({ window: WINDOW, serial: -1, width: 4, height: 4, rects: [] }).ok, false)
  assert.equal(
    validate_frame_meta({ window: WINDOW, serial: 0, width: 4, height: 4, format: 'rgb24', rects: [] }).ok,
    false,
  )
  assert.equal(
    validate_frame_meta({ window: WINDOW, serial: 0, width: 4, height: 4, rects: [{ x: 0, y: 0, w: 0, h: 1 }] }).ok,
    false,
  )
})

await test('frame payload size must match raw rects and deflate payloads are accepted', () => {
  const small = frame({
    window: WINDOW,
    serial: 1,
    width: 2,
    height: 2,
    rects: [{ x: 0, y: 0, w: 1, h: 1 }],
    payload: new Uint8Array(3),
  })
  assert.equal(parse_message(small).ok, false)
  const ok = frame({
    window: WINDOW,
    serial: 1,
    width: 2,
    height: 2,
    rects: [{ x: 0, y: 0, w: 1, h: 1 }],
    payload: new Uint8Array(4),
  })
  assert.equal(parse_message(ok).ok, true)
  const deflated = frame({
    window: WINDOW,
    serial: 2,
    width: 2,
    height: 2,
    rects: [{ x: 0, y: 0, w: 2, h: 2 }],
    payload: Uint8Array.of(1, 2, 3),
    encoding: ENCODING_DEFLATE_RAW,
  })
  const parsed = parse_message(deflated)
  assert.ok(parsed.ok)
  assert.equal(parsed.message.encoding, ENCODING_DEFLATE_RAW)
  const empty_deflated = frame({
    window: WINDOW,
    serial: 3,
    width: 2,
    height: 2,
    rects: [],
    payload: Uint8Array.of(1),
    encoding: ENCODING_DEFLATE_RAW,
  })
  assert.equal(parse_message(empty_deflated).ok, false)
})

await test('acks and all input kinds round-trip and invalid inputs are rejected', () => {
  assert.deepEqual(roundtrip(window_ack({ window: WINDOW, serial: 4 })).metadata, { window: WINDOW, serial: 4 })
  assert.deepEqual(roundtrip(paint_ack({ window: WINDOW, serial: 5 })).metadata, { window: WINDOW, serial: 5 })
  const events = [
    input({ kind: 'motion', window: WINDOW, x: 10, y: -4, modifiers: 1 }),
    input({ kind: 'button', window: WINDOW, button: 1, pressed: true, x: 2, y: 3 }),
    input({ kind: 'key', window: WINDOW, keysym: 0x61, keycode: 38, pressed: true }),
    input({ kind: 'scroll', window: WINDOW, dx: 0, dy: -1, modifiers: 4 }),
    input({ kind: 'focus', window: WINDOW, focused: false }),
  ]
  for (const event of events) {
    const parsed = roundtrip(event)
    assert.equal(parsed.metadata.kind, event.metadata.kind)
    assert.equal(parsed.metadata.window, WINDOW)
  }
  assert.equal(validate_input({ kind: 'motion', window: WINDOW, x: 1, y: 2 }).metadata.modifiers, 0)
  assert.equal(parse_message(input({ kind: 'tap', window: WINDOW })).ok, false)
  assert.equal(parse_message(input({ kind: 'button', window: WINDOW, button: 0, pressed: true })).ok, false)
  assert.equal(parse_message(input({ kind: 'button', window: WINDOW, button: 1 })).ok, false)
  assert.equal(parse_message(input({ kind: 'key', window: WINDOW, keysym: 0, pressed: true })).ok, false)
  assert.equal(parse_message(input({ kind: 'scroll', window: WINDOW, dx: 'x', dy: 1 })).ok, false)
  assert.equal(parse_message(input({ kind: 'focus', window: WINDOW, focused: 'yes' })).ok, false)
})

await test('clipboard offer, request and data round-trip', () => {
  const offer = roundtrip(clipboard_offer())
  assert.equal(offer.metadata.selection, 'CLIPBOARD')
  assert.deepEqual(offer.metadata.mimes, [...TEXT_MIMES])
  assert.deepEqual(roundtrip(clipboard_request({ selection: 'PRIMARY', mime: 'UTF8_STRING' })).metadata, {
    selection: 'PRIMARY',
    mime: 'UTF8_STRING',
  })
  assert.deepEqual(roundtrip(clipboard_data({ data: 'hello' })).metadata, {
    selection: 'CLIPBOARD',
    mime: 'UTF8_STRING',
    data: 'hello',
  })
  assert.equal(parse_message(clipboard_offer({ selection: 'CLIP', mimes: [] })).ok, false)
  assert.equal(parse_message(clipboard_data({ data: 5 })).ok, false)
  assert.equal(parse_message(clipboard_request({ mime: '' })).ok, false)
})

await test('parse_message rejects unknown types, payloads on non-frame messages and bad encodings', () => {
  assert.equal(parse_message(null).ok, false)
  assert.equal(parse_message({ type: 999, metadata: {} }).ok, false)
  assert.equal(parse_message({ type: MESSAGE_TYPES.PING, metadata: { id: 0 }, payload: new Uint8Array(1) }).ok, false)
  assert.equal(parse_message({ type: MESSAGE_TYPES.PING, metadata: { id: 0 }, encoding: 7 }).ok, false)
  assert.equal(parse_message({ type: MESSAGE_TYPES.PING, metadata: { id: -1 } }).ok, false)
  assert.equal(parse_message({ type: MESSAGE_TYPES.PING, metadata: { id: 0 }, payload: 'nope' }).ok, false)
  assert.equal(parse_message(hello({ id: 'a', display: ':1', caps: [] })).ok, false)
  assert.equal(parse_message(hello({ id: '', display: ':1', nonce: 'n', caps: [] })).ok, false)
  assert.equal(parse_message(error_message({ message: '' })).ok, false)
  assert.equal(parse_message(window_ack({ window: WINDOW, serial: -1 })).ok, false)
})
