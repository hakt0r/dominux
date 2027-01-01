import { tcp } from 'rt:net'
import { format_host_port, validate_bind_host } from '../mesh/bind.js'
import { the_error } from '../async.js'
const PORT_BASE = 6000, BIND_BACKLOG = 128, HOST_FIELDS = ['listenHost', 'bindHost', 'bind_host', 'tcpHost']
const requested_host = (config) => {
  for (const field of HOST_FIELDS) {
    if (config[field] !== undefined && config[field] !== null) return config[field]
  }
  return null
}
export const tcp_host_of = (config) => {
  const host = requested_host(config)
  if (host === null) return null
  const checked = validate_bind_host(host)
  if (!checked.ok) throw new Error(`dominux: bad value for -listen-host: ${host}: ${checked.errors.join('; ')}`)
  return checked.host === '*' ? '0.0.0.0' : checked.host
}
export const tcp_port_of = (config) => {
  const port = config.tcpPort ?? PORT_BASE + config.display
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`dominux: invalid TCP port: ${port}`)
  return port
}
export const listener_name = (host, port) => (host === null ? `:${port}` : format_host_port(host, port))
export const bind_tcp = async (host, port, log, adapter = tcp) => {
  const name = listener_name(host, port), bind_host = host ?? '0.0.0.0'
  const listener = await Promise.resolve()
    .then(() => adapter.listen({ host: bind_host, port, backlog: BIND_BACKLOG }))
    .catch(the_error)
  if (listener instanceof Error) throw new Error(`dominux: bind tcp ${name} failed: ${listener.message}`)
  log.info('server', 'listening', { transport: 'tcp', host: bind_host, port, name })
  return { fd: listener.fd, listener, host, port, name }
}
