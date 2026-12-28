import { create_event_hub } from '../src/service/events.js'
import { create_service_manager, INTERFACE, OBJECT_PATH } from '../src/service/manager/index.js'

const ROOTS = Object.freeze({
  scope: 'session',
  session_id: 'mgr',
  runtime: '/run/dominux-mgr',
  state: '/state/dominux-mgr',
  log: '/log/dominux-mgr',
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const error = (code, message = code) => Object.assign(new Error(message), { code })

const RECORD = Object.freeze({
  name: 'dbus',
  description: 'dominux session bus',
  scope: 'session',
  manager: 'session',
  active: 'active',
  sub: 'running',
  pid: 4321,
  mainPid: 4321,
  exitCode: null,
  exitSignal: null,
  restarts: 2,
  since: 1798329600,
  ready: true,
  healthy: true,
  sockets: ['bus'],
  unitPath: null,
})

const fake_bus = (options = {}) => {
  const handlers = []
  const sent = []
  const signals = []
  const calls = []
  const bus = {
    on(rule, handler) {
      const record = { rule, handler, active: true }
      handlers.push(record)
      return () => {
        record.active = false
        const index = handlers.indexOf(record)
        if (index >= 0) handlers.splice(index, 1)
      }
    },
    send(fields) {
      sent.push(fields)
      return Promise.resolve(1)
    },
    emit(fields) {
      signals.push(fields)
      return Promise.resolve(2)
    },
    request_name(name) {
      calls.push(['request_name', name])
      return Promise.resolve(options.request_name ?? { code: 1 })
    },
    release_name(name) {
      calls.push(['release_name', name])
      return Promise.resolve({ code: 1 })
    },
    pump() {
      calls.push(['pump'])
      return Promise.resolve(0)
    },
    close() {
      calls.push(['close'])
      return Promise.resolve()
    },
    call(request) {
      calls.push(['call', request.member, request.body])
      const reply = options.replies?.[request.member]
      return Promise.resolve(typeof reply === 'function' ? reply(request) : reply ?? [])
    },
  }
  return { bus, handlers, sent, signals, calls }
}

const control_of = (overrides = {}) => ({
  list: async () => [{ ...RECORD }],
  status: async (name) => {
    if (name === 'dbus') return { ...RECORD }
    if (name === 'null') return null
    return error('unknown-unit', `unknown service unit ${name}`)
  },
  start: async (name) => {
    if (name === 'bad') return error('failed', 'boom')
    if (name === 'slow') return error('timeout', 'timed out')
    if (name === 'nom') return error('not-managable', 'managed by host')
    if (name === 'denied') return error('permission-denied', 'nope')
    return { ...RECORD }
  },
  stop: async (name) => (name === 'denied' ? error('permission-denied', 'nope') : { ...RECORD, active: 'inactive' }),
  restart: async (name) => (name === 'nom' ? error('not-managable', 'managed by host') : { ...RECORD }),
  reload: async () => ({}),
  ...overrides,
})

const info = (member, body = [], signature = body.length === 0 ? '' : 's', extra = {}) => ({
  sender: ':1.5',
  serial: 9,
  path: OBJECT_PATH,
  interface: INTERFACE,
  member,
  signature,
  body,
  ...extra,
})

const make_manager = async (overrides = {}) => {
  const fake = overrides.fake ?? fake_bus()
  const events = overrides.events ?? create_event_hub()
  const control = overrides.control ?? control_of()
  const manager = create_service_manager({
    bus: fake.bus,
    control,
    events,
    authorize: overrides.authorize,
    allowed_senders: overrides.allowed_senders,
    owns_bus: overrides.owns_bus,
  })
  await manager.start()
  return { manager, ...fake, events, control }
}

export { control_of, error, fake_bus, info, make_manager, RECORD, ROOTS, settle }
