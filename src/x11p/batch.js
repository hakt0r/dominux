import { error_text } from 'rt:x11'
import { concat, intern_atom, u32_at } from 'rt:x11/wire.js'

const has_channel = (connection) =>
  typeof connection?.channel?.send === 'function' && typeof connection.channel.read_packet === 'function'

export const assert_replies = (replies) => {
  for (const reply of replies) {
    if (reply[0] === 0) throw new Error(`x11: ${error_text(reply)}`)
  }
  return replies
}

const read_replies = async (channel, count) => {
  const replies = []
  while (replies.length < count) {
    const packet = await channel.read_packet()
    if (packet === null || packet === undefined) throw new Error('x11: the server closed the connection')
    if (packet[0] === 1 || packet[0] === 0) replies.push(packet)
    else if (typeof channel.stash === 'function') channel.stash(packet)
  }
  return replies
}

export const request_batch = async (connection, packets) => {
  if (packets.length === 0) return []
  if (!has_channel(connection)) {
    const replies = []
    for (const packet of packets) replies.push(await connection.roundtrip(packet))
    return replies
  }
  await connection.send(concat(packets))
  return read_replies(connection.channel, packets.length)
}

export const intern_atoms_batched = async (connection, names) => {
  if (!has_channel(connection)) return connection.intern_atoms(names)
  const replies = assert_replies(await request_batch(connection, names.map(intern_atom)))
  const atoms = {}
  for (let index = 0; index < names.length; index++) atoms[names[index]] = u32_at(replies[index], 8)
  return atoms
}
