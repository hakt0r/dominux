import { connect } from 'rt:x11'
import { collect_outputs } from './outputs.js'
import { the_error, the_null } from '../async.js'
export const open_randr = async (socket) => {
  const connection = await connect({ socket }).catch(the_error)
  if (connection instanceof Error) return connection
  return {
    root: connection.root,
    screen: connection.screen,
    roundtrip: (packet) => connection.roundtrip(packet),
    close: () => connection.close(),
  }
}
export const read_randr_outputs = (randr) =>
  collect_outputs({ root: randr.root, screen: randr.screen, roundtrip: randr.roundtrip })
export const close_randr = (randr) =>
  randr === null || randr === undefined ? Promise.resolve(null) : randr.close().catch(the_null)
