// bar-x11-atoms — the bar interns all of its atoms in one pipelined request
// batch instead of one roundtrip per atom.

import { assert, test } from 'test:runner'
import { connect_surface } from '../src/bar/x11.js'

const INTERN_ATOM = 16
const ATOM_COUNT = 10

const packets_in = (bytes) => {
  const out = []
  let at = 0
  while (at + 4 <= bytes.length) {
    const words = bytes[at + 2] | (bytes[at + 3] << 8)
    const length = words * 4
    if (words === 0 || at + length > bytes.length) break
    out.push(bytes.subarray(at, at + length))
    at += length
  }
  return out
}

const fake_connection = () => {
  const replies = []
  for (let index = 0; index < ATOM_COUNT; index++) {
    const reply = new Uint8Array(32)
    reply[0] = 1
    reply[1] = 1
    const value = 0x100 + index
    reply[8] = value & 0xff
    reply[9] = (value >> 8) & 0xff
    replies.push(reply)
  }
  const sent = []
  let reads = 0
  const channel = {
    async send(bytes) {
      sent.push(Uint8Array.from(bytes))
      return bytes.length
    },
    async read_packet() {
      reads += 1
      if (replies.length === 0) throw new Error('no atom reply queued')
      return replies.shift()
    },
    stash() {},
  }
  const connection = {
    root: 0x100,
    id_base: 0x200000,
    depth: 24,
    visual: 0x21,
    max_request: 65535,
    screen: { index: 0, width: 1920, height: 1080 },
    channel,
    sent,
    get reads() {
      return reads
    },
    send: (bytes, fds = []) => channel.send(bytes, fds),
    async roundtrip() {
      const reply = new Uint8Array(32)
      reply[0] = 1
      reply[1] = 1
      return reply
    },
    pump: async () => [],
    wait: async () => false,
    close: async () => null,
  }
  return connection
}

await test('the bar surface interns every atom in one request batch', async () => {
  const connection = fake_connection()
  const surface = await connect_surface({ socket: ':1', connect_of: async () => connection })
  assert.equal(surface.width, 1920)
  assert.equal(connection.sent.length, 2, 'one write for the atom batch and one for the window setup')
  const atoms = packets_in(connection.sent[0])
  assert.equal(atoms.length, ATOM_COUNT, 'all atom requests are pipelined together')
  assert.ok(atoms.every((packet) => packet[0] === INTERN_ATOM), 'every pipelined packet is InternAtom')
  assert.equal(connection.reads, ATOM_COUNT, 'each reply is consumed once')
  assert.equal(packets_in(connection.sent[1])[0][0], 1, 'CreateWindow follows the atom batch')
  await surface.close()
})
