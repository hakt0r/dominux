import { create_portal, PORTAL_PATH } from '../src/subsystems/portal/service.js'
export const flush = async () => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve()
}
let serial = 0
export const call = (interface_name, member, signature = '', body = [], extra = {}) => {
  serial += 1
  return {
    type: 'method_call',
    sender: extra.sender ?? ':1.50',
    path: extra.path ?? PORTAL_PATH,
    interface: interface_name,
    member,
    signature,
    body,
    serial: extra.serial ?? serial,
    fds: extra.fds ?? [],
  }
}
export const fake_bus = (options = {}) => {
  const calls = {
    request_name: [],
    release_name: [],
    on: [],
    sent: [],
    emitted: [],
    called: [],
    closed_fds: [],
    log: [],
  }
  const handlers = []
  const result_for = (fields) =>
    typeof options.reply === 'function' ? options.reply(fields) : options.reply ?? undefined
  return {
    calls,
    connected: true,
    fds: true,
    async request_name(name, flags) {
      calls.request_name.push([name, flags])
      return { code: options.code ?? 1 }
    },
    async release_name(name) {
      calls.release_name.push(name)
      return { code: 1 }
    },
    on(rule, handler) {
      calls.on.push(rule)
      handlers.push(handler)
      return () => {
        const index = handlers.indexOf(handler)
        if (index >= 0) handlers.splice(index, 1)
      }
    },
    send(fields) {
      calls.sent.push(fields)
      calls.log.push(fields)
      return 1
    },
    emit(fields) {
      calls.emitted.push(fields)
      calls.log.push(fields)
      return 1
    },
    async call(fields) {
      calls.called.push(fields)
      return result_for(fields)
    },
    async call_with_fds(fields) {
      calls.called.push(fields)
      return result_for(fields)
    },
    async close_fd(fd) {
      calls.closed_fds.push(fd)
    },
    deliver(message) {
      for (const handler of [...handlers]) handler(message)
    },
  }
}
export const fixture = (options = {}) => {
  const bus = fake_bus(options)
  const portal = create_portal({
    bus,
    settings: options.settings,
    network: options.network,
    env: options.portal_env ?? options.env,
  })
  return { bus, portal }
}
export const replied = (bus) => bus.calls.sent.filter((fields) => fields.type === 'method_return')
export const last_reply = (bus) => replied(bus).at(-1)
export const errors_of = (bus) => bus.calls.sent.filter((fields) => fields.type === 'error')
export const responses = (bus) => bus.calls.emitted.filter((fields) => fields.member === 'Response')
export const signals_of = (bus, member) => bus.calls.emitted.filter((fields) => fields.member === member)
export const deliver = async (bus, message) => {
  bus.deliver(message)
  await flush()
}
