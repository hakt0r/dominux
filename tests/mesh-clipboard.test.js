import { assert, test } from 'test:runner'
import {
  allow_peer,
  clipboard_chunks,
  create_clipboard,
  INCR_CHUNK_BYTES,
  MAX_CLIPBOARD_BYTES,
  offer_for,
  peer_allowed,
  receive_text,
  relay_chunks,
  set_local_text,
  text_bytes,
} from '../src/mesh/clipboard.js'

await test('text byte size counts UTF-8 bytes', () => {
  assert.equal(text_bytes('hello'), 5)
  assert.equal(text_bytes('hé'), 3)
  assert.equal(text_bytes('😀'), 4)
  assert.equal(text_bytes(''), 0)
  assert.equal(MAX_CLIPBOARD_BYTES, 1024 * 1024)
  assert.equal(INCR_CHUNK_BYTES, 64 * 1024)
})

await test('clipboard_chunks splits on code points and respects byte limits', () => {
  assert.deepEqual(clipboard_chunks(''), [])
  assert.deepEqual(clipboard_chunks('abc', 10), ['abc'])
  const text = 'aé😀b😀c'
  const chunks = clipboard_chunks(text, 5)
  assert.equal(chunks.join(''), text)
  for (const chunk of chunks) assert.ok(text_bytes(chunk) <= 5, `${chunk} fits`)
  assert.deepEqual(clipboard_chunks('abc', 0), [])
  assert.deepEqual(clipboard_chunks(5, 10), [])
})

await test('local and remote text obey size caps, selections and mimes', () => {
  const state = create_clipboard({ max_bytes: 8, chunk_bytes: 4 })
  const local = set_local_text(state, { text: 'héllo' })
  assert.ok(local.ok)
  assert.equal(local.entry.source, 'local')
  assert.equal(local.entry.bytes, 6)
  assert.deepEqual(local.entry.chunks, ['hél', 'lo'])
  const remote = receive_text(state, { selection: 'PRIMARY', mime: 'UTF8_STRING', text: 'hi' })
  assert.ok(remote.ok)
  assert.equal(remote.entry.source, 'remote')
  assert.equal(remote.entry.selection, 'PRIMARY')
  const too_big = set_local_text(state, { text: '123456789' })
  assert.equal(too_big.ok, false)
  assert.ok(too_big.errors[0].includes('exceeds 8 bytes'))
  assert.equal(set_local_text(state, { selection: 'CLIP', text: 'x' }).ok, false)
  assert.equal(set_local_text(state, { mime: 'text/html', text: 'x' }).ok, false)
  assert.equal(set_local_text(state, { text: 5 }).ok, false)
  assert.deepEqual(offer_for(state, 'PRIMARY'), { ok: true, selection: 'PRIMARY', mimes: ['UTF8_STRING'] })
  assert.equal(offer_for(state, 'CLIPBOARD').mimes[0], 'UTF8_STRING')
})

await test('disabled clipboard relay rejects local, remote and relay operations', () => {
  const state = create_clipboard({ allow: false })
  assert.equal(set_local_text(state, { text: 'hello' }).ok, false)
  assert.equal(receive_text(state, { text: 'hello' }).ok, false)
  const allowed = create_clipboard()
  allow_peer(allowed, 'laptop', true)
  set_local_text(allowed, { text: 'hello' })
  assert.equal(relay_chunks(allowed, { peer: 'laptop' }).ok, true)
})

await test('relay_chunks requires peer opt-in and returns chunks', () => {
  const state = create_clipboard({ chunk_bytes: 3 })
  set_local_text(state, { text: 'abcdefg' })
  assert.equal(peer_allowed(state, 'laptop'), false)
  const denied = relay_chunks(state, { peer: 'laptop' })
  assert.equal(denied.ok, false)
  assert.ok(denied.errors[0].includes('not allowed'))
  assert.equal(allow_peer(state, '', true).ok, false)
  assert.ok(allow_peer(state, 'laptop', true).ok)
  assert.equal(peer_allowed(state, 'laptop'), true)
  const relayed = relay_chunks(state, { peer: 'laptop', selection: 'CLIPBOARD' })
  assert.ok(relayed.ok)
  assert.equal(relayed.mime, 'UTF8_STRING')
  assert.equal(relayed.bytes, 7)
  assert.deepEqual(relayed.chunks, ['abc', 'def', 'g'])
  assert.equal(relay_chunks(state, { peer: 'laptop', selection: 'PRIMARY' }).ok, false)
  allow_peer(state, 'laptop', false)
  assert.equal(relay_chunks(state, { peer: 'laptop' }).ok, false)
})
