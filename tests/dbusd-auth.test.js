import { test, assert } from 'test:runner'
import { create_auth } from '../src/dbusd/auth.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'
const UID = 1000
const UID_HEX = '31303030'

const make = (options = {}) => {
  const clock = { value: 1000 }
  const auth = create_auth({ uid: UID, guid: GUID, now: () => clock.value, ...options })
  assert.ok(!(auth instanceof Error), auth?.message)
  return { auth, clock }
}

const feed_text = (auth, text) => auth.feed(ENCODER.encode(text))

const output_text = (result) => DECODER.decode(result.output)

const assert_result = (result, expected) => {
  for (const [key, value] of Object.entries(expected)) assert.equal(result[key], value, key)
}

await test('EXTERNAL authentication accepts the matching peer uid then BEGIN', () => {
  const { auth } = make()
  const started = feed_text(auth, `\0AUTH EXTERNAL ${UID_HEX}\r\n`)
  assert_result(started, {
    state: 'waiting_begin',
    authenticated: false,
    done: false,
    guid: GUID,
    unix_fd: false,
    error: null,
  })
  assert.equal(output_text(started), `OK ${GUID}\r\n`)
  assert.equal(started.trailing.length, 0)
  const begun = feed_text(auth, 'BEGIN\r\n')
  assert_result(begun, {
    state: 'authenticated',
    authenticated: true,
    done: true,
    guid: GUID,
    unix_fd: false,
    error: null,
  })
  assert.equal(output_text(begun), '')
  assert.equal(begun.trailing.length, 0)
})

await test('authentication accepts a split NUL and byte-by-byte delivery', () => {
  const { auth } = make()
  const nul = auth.feed(Uint8Array.from([0]))
  assert.equal(nul.state, 'auth')
  assert.equal(output_text(nul), '')
  assert.equal(output_text(feed_text(auth, `AUTH EXTERNAL ${UID_HEX}\r\n`)), `OK ${GUID}\r\n`)
  assert.equal(feed_text(auth, 'BEGIN\r\n').authenticated, true)

  const byte_auth = make().auth
  const stream = ENCODER.encode(`\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`)
  let last = null
  for (const byte of stream) last = byte_auth.feed(Uint8Array.from([byte]))
  assert.equal(last.authenticated, true)
  assert.equal(last.guid, GUID)
})

await test('a missing leading NUL or embedded NUL fails authentication', () => {
  const { auth } = make()
  const result = feed_text(auth, `AUTH EXTERNAL ${UID_HEX}\r\n`)
  assert.equal(result.state, 'failed')
  assert.ok(result.error instanceof Error)
  assert.match(result.error.message, /NUL/)
  assert.equal(result.authenticated, false)
  const after = feed_text(auth, 'BEGIN\r\n')
  assert.equal(after.state, 'failed')
  assert.ok(after.error instanceof Error)
  const binary = make().auth
  const rejected = binary.feed(Uint8Array.from([0, 0x6c, 0x01, 0x00, 0x01, 0x00, 0x00]))
  assert.equal(rejected.state, 'failed')
  assert.ok(rejected.error instanceof Error)
})

await test('pipelined empty EXTERNAL uses the dbus-daemon DATA challenge', () => {
  const { auth } = make()
  const stream = `\0AUTH EXTERNAL\r\nDATA\r\nNEGOTIATE_UNIX_FD\r\nBEGIN\r\n`
  const result = feed_text(auth, stream)
  assert.equal(output_text(result), `DATA\r\nOK ${GUID}\r\nAGREE_UNIX_FD\r\n`)
  assert.equal(result.authenticated, true)
  assert.equal(result.state, 'authenticated')
})

await test('empty EXTERNAL responses use the DATA challenge and the injected peer uid', () => {
  for (const line of ['AUTH EXTERNAL\r\n', 'AUTH EXTERNAL \r\n']) {
    const { auth } = make()
    const result = feed_text(auth, `\0${line}`)
    assert.equal(result.state, 'waiting_data')
    assert.equal(output_text(result), 'DATA\r\n')
    const done = feed_text(auth, 'DATA\r\n')
    assert.equal(done.state, 'waiting_begin')
    assert.equal(output_text(done), `OK ${GUID}\r\n`)
  }
  const no_uid = make({ uid: undefined }).auth
  const result = feed_text(no_uid, '\0AUTH EXTERNAL\r\n')
  assert.equal(result.state, 'auth')
  assert.equal(output_text(result), 'REJECTED EXTERNAL\r\n')
})

await test('EXTERNAL mismatches and malformed hex are REJECTED and allow retry', () => {
  const mismatch = make()
  const rejected = feed_text(mismatch.auth, '\0AUTH EXTERNAL 31303031\r\n')
  assert.equal(rejected.state, 'auth')
  assert.equal(output_text(rejected), 'REJECTED EXTERNAL\r\n')
  assert.equal(rejected.guid, null)
  const retried = feed_text(mismatch.auth, `AUTH EXTERNAL ${UID_HEX}\r\n`)
  assert.equal(retried.state, 'waiting_begin')
  assert.equal(output_text(retried), `OK ${GUID}\r\n`)

  for (const response of ['zz', '313', '616263', '2d31', '393939393939393939393939393939393939']) {
    const { auth } = make()
    const result = feed_text(auth, `\0AUTH EXTERNAL ${response}\r\n`)
    assert.equal(result.state, 'auth', response)
    assert.equal(output_text(result), 'REJECTED EXTERNAL\r\n', response)
  }
})

await test('AUTH without a mechanism lists the enabled mechanisms', () => {
  const plain = feed_text(make().auth, '\0AUTH\r\n')
  assert.equal(plain.state, 'auth')
  assert.equal(output_text(plain), 'REJECTED EXTERNAL\r\n')
  const anonymous = feed_text(make({ allow_anonymous: true }).auth, '\0AUTH\r\n')
  assert.equal(output_text(anonymous), 'REJECTED EXTERNAL ANONYMOUS\r\n')
  assert.equal(output_text(feed_text(make().auth, '\0AUTH DBUS_COOKIE_SHA1 3132\r\n')), 'REJECTED EXTERNAL\r\n')
})

await test('ANONYMOUS succeeds only when explicitly enabled', () => {
  const disabled = feed_text(make().auth, '\0AUTH ANONYMOUS\r\n')
  assert.equal(disabled.state, 'auth')
  assert.equal(output_text(disabled), 'REJECTED EXTERNAL\r\n')
  const { auth } = make({ allow_anonymous: true, uid: undefined })
  const enabled = feed_text(auth, '\0AUTH ANONYMOUS\r\n')
  assert.equal(enabled.state, 'waiting_begin')
  assert.equal(output_text(enabled), `OK ${GUID}\r\n`)
  assert.equal(feed_text(auth, 'BEGIN\r\n').authenticated, true)
})

await test('NEGOTIATE_UNIX_FD answers AGREE_UNIX_FD before and after OK', () => {
  const { auth } = make()
  const early = feed_text(auth, `\0NEGOTIATE_UNIX_FD\r\nAUTH EXTERNAL ${UID_HEX}\r\n`)
  assert.equal(output_text(early), `AGREE_UNIX_FD\r\nOK ${GUID}\r\n`)
  assert.equal(early.unix_fd, true)
  const late = feed_text(auth, 'NEGOTIATE_UNIX_FD\r\nBEGIN\r\n')
  assert.equal(output_text(late), 'AGREE_UNIX_FD\r\n')
  assert.equal(late.state, 'authenticated')
  assert.equal(late.unix_fd, true)
})

await test('NEGOTIATE_UNIX_FD answers ERROR when FD passing is disabled', () => {
  const { auth } = make({ allow_unix_fd: false })
  const before = feed_text(auth, `\0NEGOTIATE_UNIX_FD\r\nAUTH EXTERNAL ${UID_HEX}\r\n`)
  assert.equal(output_text(before), `ERROR\r\nOK ${GUID}\r\n`)
  assert.equal(before.unix_fd, false)
  const after = feed_text(auth, 'NEGOTIATE_UNIX_FD\r\nBEGIN\r\n')
  assert.equal(output_text(after), 'ERROR\r\n')
  assert.equal(after.authenticated, true)
  assert.equal(after.unix_fd, false)
})

await test('BEGIN before OK, DATA and unknown commands are ERROR values', () => {
  for (const command of ['BEGIN\r\n', 'DATA\r\n', 'DATA 3130\r\n', 'FOO\r\n', '\r\n', 'AUTH EXTERNAL a b\r\n']) {
    const { auth } = make()
    const result = feed_text(auth, `\0${command}`)
    assert.equal(result.state, 'auth', command)
    assert.equal(output_text(result), 'ERROR\r\n', command)
  }
})

await test('CANCEL and client ERROR return to waiting for AUTH', () => {
  const { auth } = make()
  const cancelled = feed_text(auth, '\0CANCEL\r\n')
  assert.equal(cancelled.state, 'auth')
  assert.equal(output_text(cancelled), 'REJECTED EXTERNAL\r\n')
  const started = feed_text(auth, `AUTH EXTERNAL ${UID_HEX}\r\n`)
  assert.equal(started.state, 'waiting_begin')
  const reset = feed_text(auth, 'CANCEL\r\n')
  assert.equal(reset.state, 'auth')
  assert.equal(reset.guid, null)
  assert.equal(output_text(reset), 'REJECTED EXTERNAL\r\n')
  assert.equal(feed_text(auth, `AUTH EXTERNAL ${UID_HEX}\r\n`).state, 'waiting_begin')
  assert.equal(output_text(feed_text(make().auth, '\0ERROR oops\r\n')), 'REJECTED EXTERNAL\r\n')
  assert.equal(output_text(feed_text(make().auth, '\0CANCEL extra\r\n')), 'ERROR\r\n')
})

await test('BEGIN returns trailing binary bytes after the auth line', () => {
  const { auth } = make()
  const stream = ENCODER.encode(`\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\nBINARY`)
  const result = auth.feed(stream)
  assert.equal(result.authenticated, true)
  assert.equal(output_text(result), `OK ${GUID}\r\n`)
  assert.equal(DECODER.decode(result.trailing), 'BINARY')
  const extra = auth.feed(ENCODER.encode('MORE'))
  assert.equal(extra.authenticated, true)
  assert.equal(DECODER.decode(extra.trailing), 'MORE')
  assert.equal(output_text(extra), '')
})

await test('multiple auth attempts in one chunk are processed in order', () => {
  const { auth } = make()
  const result = feed_text(auth, '\0AUTH EXTERNAL 31303031\r\nAUTH EXTERNAL\r\nDATA\r\nBEGIN\r\n')
  assert.equal(result.authenticated, true)
  assert.equal(output_text(result), `REJECTED EXTERNAL\r\nDATA\r\nOK ${GUID}\r\n`)
})

await test('line length, line count and timeout limits fail authentication', () => {
  const long_line = make({ max_line_bytes: 16 }).auth
  const too_long = feed_text(long_line, `\0${'X'.repeat(17)}`)
  assert.equal(too_long.state, 'failed')
  assert.ok(too_long.error instanceof Error)
  assert.match(too_long.error.message, /too long/)
  const long_complete = feed_text(make({ max_line_bytes: 16 }).auth, `\0${'X'.repeat(17)}\r\n`)
  assert.equal(long_complete.state, 'failed')

  const lines = feed_text(make({ max_lines: 2 }).auth, '\0AUTH\r\nAUTH\r\nAUTH\r\n')
  assert.equal(lines.state, 'failed')
  assert.ok(lines.error instanceof Error)
  assert.match(lines.error.message, /too many/)
  assert.equal(output_text(lines), 'REJECTED EXTERNAL\r\nREJECTED EXTERNAL\r\n')

  const timed = make({ timeout_ms: 100 })
  assert.equal(timed.auth.feed(ENCODER.encode(`\0AUTH EXTERNAL ${UID_HEX}\r\n`), 1000).state, 'waiting_begin')
  const slot = make({ timeout_ms: 100 })
  slot.clock.value = 1100
  const expired = slot.auth.feed(ENCODER.encode(`\0AUTH EXTERNAL ${UID_HEX}\r\n`))
  assert.equal(expired.state, 'failed')
  assert.ok(expired.error instanceof Error)
  assert.match(expired.error.message, /timed out/)
})

await test('create_auth requires a guid and feed requires bytes', () => {
  assert.ok(create_auth({ uid: UID }) instanceof Error)
  assert.ok(create_auth({ uid: UID, guid: '' }) instanceof Error)
  assert.ok(create_auth({ uid: UID, guid: 'bad\r\nguid' }) instanceof Error)
  const { auth } = make()
  const result = auth.feed('not-bytes')
  assert.equal(result.state, 'failed')
  assert.ok(result.error instanceof Error)
})

