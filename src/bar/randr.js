// randr — the supervisor's own X connection, used only to enumerate outputs.
// The monitor list is re-read on a timer, so this connection stays open.

import { connect } from 'rt:x11'
import { load_shim } from '../backend/shim.js'
import { collect_outputs } from './outputs.js'

const the_error = (error) => error
const the_null = () => null

export const open_randr = async (socket) => {
  const shim = await Promise.resolve().then(() => load_shim()).catch(the_error)
  if (shim instanceof Error) return shim
  const connection = await connect({ socket, shim }).catch(the_error)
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
