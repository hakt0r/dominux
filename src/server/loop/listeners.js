import { chmod, mkdir, readFile, remove, writeFile } from 'rt:io'
import { noop, the_null } from '../../async.js'
import { bind_tcp, tcp_host_of, tcp_port_of } from '../listen.js'
const SOCKET_MODE = 0o777
const socket_path = (display) => `/tmp/.X11-unix/X${display}`
const lock_is_stale = async (text) => {
  const pid = Number.parseInt(text.trim(), 10)
  if (!Number.isInteger(pid) || pid <= 0) return true
  return (await readFile(`/proc/${pid}/cmdline`).catch(the_null)) === null
}
const prepare_socket = async (config, log, shim) => {
  await mkdir('/tmp/.X11-unix').catch(noop)
  await chmod('/tmp/.X11-unix', 0o1777).catch(noop)
  const lock = `/tmp/.X${config.display}-lock`, existing = await readFile(lock, { encoding: 'utf8' }).catch(the_null)
  if (existing !== null && !await lock_is_stale(existing)) {
    throw new Error(`dominux: display :${config.display} is already locked (${lock})`)
  }
  if (existing !== null) await remove(socket_path(config.display)).catch(noop)
  const pid = await shim.getpid()
  await writeFile(lock, `${pid}\n`)
  log.debug('server', 'lock acquired', { lock, pid })
  return { path: socket_path(config.display), lock }
}
const bind_socket = async (shim, path, log) => {
  const fd = await shim.socket_unix()
  if (fd < 0) throw new Error(`dominux: socket(2) failed: ${await shim.strerror(await shim.errno())}`)
  if ((await shim.bind_unix(fd, path, SOCKET_MODE)) < 0) {
    throw new Error(`dominux: bind(${path}) failed: ${await shim.strerror(await shim.errno())}`)
  }
  if ((await shim.listen(fd, 128)) < 0) throw new Error('dominux: listen(2) failed')
  log.info('server', 'listening', { transport: 'unix', path })
  return fd
}
export const prepare_listeners = async (config, log, shim) => {
  const transports = Array.isArray(config.listen) ? config.listen : ['unix']
  if (transports.length === 0) throw new Error('dominux: no listen transport selected')
  const tcpHost = transports.includes('tcp') ? tcp_host_of(config) : null
  const tcpPort = transports.includes('tcp') ? tcp_port_of(config) : null, listeners = []
  let lock = null, unixPath = null
  if (transports.includes('unix')) {
    const prepared = await prepare_socket(config, log, shim)
    lock = prepared.lock
    unixPath = prepared.path
    listeners.push({ fd: await bind_socket(shim, unixPath, log), transport: 'unix', name: unixPath })
  }
  if (transports.includes('tcp')) listeners.push({ ...await bind_tcp(shim, tcpHost, tcpPort, log), transport: 'tcp' })
  return { listeners, lock, unixPath }
}
