import { env } from 'rt:io'
import { control_path } from './config.js'
const DEFAULT_SOCKET = '/tmp/.X11-unix/X0'
export const socket_of = (display) => {
  const match = /^:(\d+)/.exec(String(display ?? ''))
  if (match !== null) return `/tmp/.X11-unix/X${match[1]}`
  return String(display ?? '').includes('/') ? String(display) : null
}
export const surface_socket = (flags = {}) =>
  flags.socket ?? socket_of(flags.display) ?? socket_of(env('DISPLAY')) ?? DEFAULT_SOCKET
export const tag_of = (socket) =>
  String(socket).slice(String(socket).lastIndexOf('/') + 1).replace(/[^0-9A-Za-z]/g, '_')
export const control_path_of = (flags = {}) => control_path(tag_of(surface_socket(flags)))
