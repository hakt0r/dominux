import { chmod, mkdir, readFile, remove, writeFile } from 'rt:io'
import { unix } from 'rt:net'
import { noop, the_error, the_null } from '../../async.js'
import { self_pid } from '../../inspect/pid.js'
import { bind_tcp, tcp_host_of, tcp_port_of } from '../listen.js'
const SOCKET_MODE = 0o777, SOCKET_BACKLOG = 128
const socket_path = (display) => `/tmp/.X11-unix/X${display}`
const lock_is_stale = async (text) => {
  const pid = Number.parseInt(text.trim(), 10)
  if (!Number.isInteger(pid) || pid <= 0) return true
  return (await readFile(`/proc/${pid}/cmdline`).catch(the_null)) === null
}
const prepare_socket = async (config, log, pid_of) => {
  await mkdir('/tmp/.X11-unix').catch(noop)
  await chmod('/tmp/.X11-unix', 0o1777).catch(noop)
  const lock = `/tmp/.X${config.display}-lock`, existing = await readFile(lock, { encoding: 'utf8' }).catch(the_null)
  if (existing !== null && !await lock_is_stale(existing)) {
    throw new Error(`dominux: display :${config.display} is already locked (${lock})`)
  }
  if (existing !== null) await remove(socket_path(config.display)).catch(noop)
  const pid = await pid_of()
  await writeFile(lock, `${pid}\n`)
  log.debug('server', 'lock acquired', { lock, pid })
  return { path: socket_path(config.display), lock }
}
const bind_socket = async (adapter, path, log) => {
  const listener = await Promise.resolve()
    .then(() => adapter.listen({ path }, { mode: SOCKET_MODE, backlog: SOCKET_BACKLOG }))
    .catch(the_error)
  if (listener instanceof Error) throw new Error(`dominux: bind(${path}) failed: ${listener.message}`)
  log.info('server', 'listening', { transport: 'unix', path })
  return listener
}
export const prepare_listeners = async (config, log, options = {}) => {
  const transports = Array.isArray(config.listen) ? config.listen : ['unix']
  if (transports.length === 0) throw new Error('dominux: no listen transport selected')
  const tcpHost = transports.includes('tcp') ? tcp_host_of(config) : null
  const tcpPort = transports.includes('tcp') ? tcp_port_of(config) : null, listeners = []
  const unix_adapter = options.unix ?? unix, pid_of = options.pid_of ?? self_pid
  let lock = null, unixPath = null
  if (transports.includes('unix')) {
    const prepared = await prepare_socket(config, log, pid_of)
    lock = prepared.lock
    unixPath = prepared.path
    const listener = await bind_socket(unix_adapter, unixPath, log)
    listeners.push({ fd: listener.fd, listener, transport: 'unix', name: unixPath })
  }
  if (transports.includes('tcp')) {
    listeners.push({ ...await bind_tcp(tcpHost, tcpPort, log, options.tcp), transport: 'tcp' })
  }
  return { listeners, lock, unixPath }
}
