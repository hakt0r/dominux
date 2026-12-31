import { noop } from '../async.js'
import { reconnect_options } from './reconnect.js'
import { DEFAULT_TIMEOUT_MS, hello_over, open_factory_of, open_link, resolve_link } from './bus-support.js'
import { create_bus } from './bus-core.js'
export const connect = async (options = {}) => {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS
  const want_fds = options.unix_fd === true || options.fds === true
  const factory = open_factory_of(options, want_fds)
  const explicit = options.reconnect ?? options.auto_reconnect
  const policy = explicit === false
    ? null
    : (reconnect_options(options) ?? (factory !== null ? reconnect_options({ reconnect: true }) : null))
  const { transport = null, address = null, uid = undefined } = options
  const link =
    await (transport !== null && transport !== undefined
      ? resolve_link(transport)
      : open_link(address, uid, options.auth_timeout, want_fds, options.unix ?? null))
  if (link instanceof Error) return link
  const unique_name = await hello_over(link, timeout)
  if (unique_name instanceof Error) {
    await Promise.resolve().then(() => link.close()).catch(noop)
    return unique_name
  }
  return create_bus(link, timeout, want_fds, {
    unique_name,
    policy,
    factory,
    on_reconnect: options.on_reconnect,
    clock: options.clock,
    now: options.now,
    sleep: options.sleep,
  })
}
