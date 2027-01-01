import { connect, socket_of } from 'rt:x11'
import { env } from 'rt:io'
const DEFAULT_SOCKET = '/tmp/.X11-unix/X1'
export const open_connection = async () => {
  return connect({ socket: socket_of(env('DISPLAY')) ?? DEFAULT_SOCKET })
}
