import { format_host_port, validate_bind_host } from '../mesh/bind.js'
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
export const bind_tcp = async (shim, host, port, log) => {
  const fd = await shim.socket_tcp()
  if (fd < 0) throw new Error(`dominux: socket(AF_INET) failed: ${await shim.strerror(await shim.errno())}`)
  const name = listener_name(host, port)
  const bound = host === null ? await shim.bind_tcp(fd, port) : await shim.bind_tcp_host(fd, host, port)
  if (bound < 0) throw new Error(`dominux: bind tcp ${name} failed: ${await shim.strerror(await shim.errno())}`)
  if ((await shim.listen(fd, BIND_BACKLOG)) < 0) throw new Error('dominux: listen(2) failed on tcp')
  log.info('server', 'listening', { transport: 'tcp', host: host ?? '0.0.0.0', port, name })
  return { fd, host, port, name }
}
