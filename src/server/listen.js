import { format_host_port, validate_bind_host } from '../mesh/bind.js'

const PORT_BASE = 6000
const HOST_FIELDS = ['listenHost', 'bindHost', 'bind_host', 'tcpHost']
const BIND_BACKLOG = 128

const requested_host = (config) => {
  for (const field of HOST_FIELDS) {
    if (config[field] !== undefined && config[field] !== null) return config[field]
  }
  return null
}

const bad_host = (host, errors) => {
  throw new Error(`dominux: bad value for -listen-host: ${host}: ${errors.join('; ')}`)
}

export const tcp_host_of = (config) => {
  const host = requested_host(config)
  if (host === null) return null
  const checked = validate_bind_host(host)
  if (!checked.ok) bad_host(host, checked.errors)
  return checked.host === '*' ? '0.0.0.0' : checked.host
}

export const tcp_port_of = (config) => {
  const port = config.tcpPort ?? PORT_BASE + config.display
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`dominux: invalid TCP port: ${port}`)
  return port
}

export const listener_name = (host, port) => (host === null ? `:${port}` : format_host_port(host, port))

const bind_address = (shim, fd, host, port) =>
  host === null ? shim.bind_tcp(fd, port) : shim.bind_tcp_host(fd, host, port)

const bind_error = async (shim, name) =>
  new Error(`dominux: bind tcp ${name} failed: ${await shim.strerror(await shim.errno())}`)

const listen_tcp = async (shim, fd, name) => {
  if ((await shim.listen(fd, BIND_BACKLOG)) < 0) throw new Error('dominux: listen(2) failed on tcp')
}

export const bind_tcp = async (shim, host, port, log) => {
  const fd = await shim.socket_tcp()
  if (fd < 0) throw new Error(`dominux: socket(AF_INET) failed: ${await shim.strerror(await shim.errno())}`)
  const name = listener_name(host, port)
  if ((await bind_address(shim, fd, host, port)) < 0) throw await bind_error(shim, name)
  await listen_tcp(shim, fd, name)
  log.info('server', 'listening', { transport: 'tcp', host: host ?? '0.0.0.0', port, name })
  return { fd, host, port, name }
}
