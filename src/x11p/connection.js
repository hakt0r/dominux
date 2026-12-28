import { connect, socket_of } from 'rt:x11'
import { env } from 'rt:io'
import { load_shim } from '../backend/shim.js'
const DEFAULT_SOCKET = '/tmp/.X11-unix/X1'
export const open_connection = async () => {
  const shim = await load_shim()
  return connect({ socket: socket_of(env('DISPLAY')) ?? DEFAULT_SOCKET, shim })
}
