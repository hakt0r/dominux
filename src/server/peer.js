import { the_error } from '../async.js'
export const tcp_peer_address = async (_fd, socket = null) => {
  if (socket === null || socket === undefined || typeof socket.peerAddress !== 'function') return ''
  const found = await Promise.resolve().then(() => socket.peerAddress()).catch(the_error)
  if (found instanceof Error || found === null || found === undefined) return ''
  return typeof found.host === 'string' ? found.host : ''
}
