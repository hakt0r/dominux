import { test, assert } from 'test:runner'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor } from '../src/service/supervisor.js'
import { create_event_hub } from '../src/service/events.js'
import {
  BUS_NAME,
  OBJECT_PATH,
  INTERFACE,
  ERRORS,
  decode_unit_properties,
  unit_properties,
  create_service_manager,
  attach_service_manager,
  connect_manager,
  create_manager_client,
} from '../src/service/manager/index.js'
import { fake_child, flush_microtasks } from './fixtures/service/helpers.js'

const ROOTS = Object.freeze({ scope: 'session', session_id: 'mgr', runtime: '/run/dominux-mgr', state: '/state/dominux-mgr', log: '/log/dominux-mgr' })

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

await test('the manager owns the bus name and serves method calls with matched serials', async () => {
  const ctx = await make_manager()
  assert.equal(ctx.manager.owned(), true)
  assert.deepEqual(ctx.handlers[0].rule, { type: 'method_call', path: OBJECT_PATH, interface: INTERFACE })
  assert.ok(ctx.calls.some(([kind, name]) => kind === 'request_name' && name === BUS_NAME))
  const list = info('ListUnits')
  await ctx.manager.handle(list)
  const list_reply = ctx.sent.at(-1)
  assert.equal(list_reply.type, 'method_return')
  assert.equal(list_reply.destination, ':1.5')
  assert.equal(list_reply.replySerial, 9)
  assert.equal(list_reply.signature, 'as')
  assert.deepEqual(list_reply.body, [['dbus']])
  const get = info('GetUnit', ['dbus'])
  await ctx.manager.handle(get)
  const get_reply = ctx.sent.at(-1)
  assert.equal(get_reply.signature, 'a{sv}')
  const props = get_reply.body[0]
  assert.ok(props instanceof Map)
  assert.equal(props.get('Name').signature, 's')
  assert.equal(props.get('Name').value, 'dbus')
  assert.equal(props.get('Description').value, 'dominux session bus')
  assert.equal(props.get('Scope').value, 'session')
  assert.equal(props.get('Manager').value, 'session')
  assert.equal(props.get('ActiveState').value, 'active')
  assert.equal(props.get('SubState').value, 'running')
  assert.equal(props.get('MainPID').signature, 'u')
  assert.equal(props.get('MainPID').value, 4321)
  assert.equal(props.get('ExitCode').signature, 'i')
  assert.equal(props.get('ExitSignal').signature, 's')
  assert.equal(props.get('ExitSignal').value, '')
  assert.equal(props.get('Restarts').value, 2)
  assert.equal(props.get('Since').signature, 't')
  assert.equal(props.get('Since').value, 1798329600000000)
  assert.equal(props.get('Ready').value, true)
  assert.equal(props.get('Healthy').value, true)
  assert.deepEqual(props.get('Sockets').value, ['bus'])
  assert.equal(props.get('UnitPath').signature, 's')
  const decoded = decode_unit_properties(props)
  assert.equal(decoded.name, 'dbus')
  assert.equal(decoded.active, 'active')
  assert.equal(decoded.pid, 4321)
  assert.equal(decoded.restarts, 2)
  assert.equal(decoded.since, 1798329600)
  assert.equal(decoded.ready, true)
  assert.equal(decoded.healthy, true)
  assert.deepEqual(decoded.sockets, ['bus'])
  const no_health = unit_properties({ ...RECORD, healthy: null })
  assert.equal(no_health.has('Healthy'), false)
  await ctx.manager.close()
})

await test('GetUnit and unit actions map control errors to the D-Bus error names', async () => {
  const ctx = await make_manager()
  const expectations = [
    ['GetUnit', ['ghost'], ERRORS.UnknownUnit],
    ['StopUnit', ['denied'], ERRORS.PermissionDenied],
    ['RestartUnit', ['nom'], ERRORS.NotManagable],
    ['StartUnit', ['bad'], ERRORS.Failed],
    ['StartUnit', ['slow'], ERRORS.Timeout],
    ['StartUnit', ['denied'], ERRORS.PermissionDenied],
  ]
  for (const [member, body, name] of expectations) {
    await ctx.manager.handle(info(member, body))
    const reply = ctx.sent.at(-1)
    assert.equal(reply.type, 'error')
    assert.equal(reply.errorName, name, `${member} ${body}`)
    assert.equal(reply.destination, ':1.5')
    assert.equal(reply.replySerial, 9)
  }
  await ctx.manager.handle(info('GetUnit', ['null']))
  assert.equal(ctx.sent.at(-1).errorName, ERRORS.UnknownUnit)
  await ctx.manager.handle(info('StartUnit', ['dbus']))
  const ok = ctx.sent.at(-1)
  assert.equal(ok.type, 'method_return')
  assert.equal(ok.signature, '')
  assert.deepEqual(ok.body, [])
  await ctx.manager.handle(info('Reload'))
  assert.equal(ctx.sent.at(-1).type, 'method_return')
  await ctx.manager.handle(info('StartUnit', []))
  assert.equal(ctx.sent.at(-1).errorName, ERRORS.InvalidArgs)
  await ctx.manager.handle(info('GetUnit', ['dbus'], ''))
  assert.equal(ctx.sent.at(-1).errorName, ERRORS.InvalidArgs)
  await ctx.manager.handle(info('Nope'))
  assert.equal(ctx.sent.at(-1).errorName, ERRORS.UnknownMethod)
  await ctx.manager.handle(info('ListUnits', [], '', { path: '/wrong' }))
  assert.equal(ctx.sent.at(-1).errorName, ERRORS.UnknownObject)
  await ctx.manager.handle(info('ListUnits', [], '', { interface: 'a.b' }))
  assert.equal(ctx.sent.at(-1).errorName, ERRORS.UnknownInterface)
  await ctx.manager.close()
})

await test('authorization rejects disallowed callers before touching the control object', async () => {
  let started = 0
  const fake = fake_bus()
  const context = await make_manager({
    fake,
    control: control_of({ start: async () => { started += 1; return { ...RECORD } } }),
    authorize: async ({ member }) => member !== 'StartUnit',
  })
  await context.manager.handle(info('StartUnit', ['dbus']))
  assert.equal(context.sent.at(-1).errorName, ERRORS.PermissionDenied)
  assert.equal(started, 0)
  await context.manager.handle(info('ListUnits'))
  assert.equal(context.sent.at(-1).type, 'method_return')
  await context.manager.close()

  const restricted = await make_manager({ allowed_senders: new Set([':1.9']) })
  await restricted.manager.handle(info('ListUnits', [], '', { sender: ':1.5' }))
  assert.equal(restricted.sent.at(-1).errorName, ERRORS.PermissionDenied)
  await restricted.manager.handle(info('ListUnits', [], '', { sender: ':1.9' }))
  assert.equal(restricted.sent.at(-1).type, 'method_return')
  await restricted.manager.close()
})

await test('state and failure events become UnitStateChanged and UnitFailed signals', async () => {
  const ctx = await make_manager()
  ctx.events.emit({ type: 'state', name: 'dbus', old: 'inactive', new: 'active', reason: null })
  ctx.events.emit({ type: 'failed', name: 'audio', reason: 'start-limit-hit', exitCode: 1 })
  await settle()
  const state_signal = ctx.signals.find((item) => item.member === 'UnitStateChanged')
  assert.equal(state_signal.path, OBJECT_PATH)
  assert.equal(state_signal.interface, INTERFACE)
  assert.equal(state_signal.signature, 'ssss')
  assert.deepEqual(state_signal.body, ['dbus', 'inactive', 'active', ''])
  const failed_signal = ctx.signals.find((item) => item.member === 'UnitFailed')
  assert.equal(failed_signal.signature, 'ssi')
  assert.deepEqual(failed_signal.body, ['audio', 'start-limit-hit', 1])
  await ctx.manager.close()
  assert.equal(ctx.manager.owned(), false)
  assert.ok(ctx.calls.some(([kind, name]) => kind === 'release_name' && name === BUS_NAME))
  const before = ctx.signals.length
  ctx.events.emit({ type: 'state', name: 'dbus', old: 'active', new: 'inactive', reason: null })
  await settle()
  assert.equal(ctx.signals.length, before)
})

await test('attach_service_manager owns a bus when connected and reports absence as an Error value', async () => {
  const fake = fake_bus()
  const attached = await attach_service_manager({ bus: fake.bus, control: control_of() })
  assert.ok(!(attached instanceof Error), String(attached))
  assert.equal(attached.owned(), true)
  await attached.close()

  const missing = await attach_service_manager({ connect: async () => new Error('no bus'), address: 'unix:path=/none' })
  assert.ok(missing instanceof Error)
  const no_address = await attach_service_manager({})
  assert.equal(no_address.code, 'not-running')
  const taken = await attach_service_manager({ bus: fake_bus({ request_name: { code: 3 } }).bus })
  assert.ok(taken instanceof Error)
  assert.equal(taken.code, 'name-taken')
})

await test('the client decodes properties and maps D-Bus errors back to control codes', async () => {
  const props = unit_properties(RECORD)
  const fake = fake_bus({
    replies: {
      ListUnits: [['dbus', 'audio']],
      GetUnit: [props],
      StartUnit: [],
      StopUnit: [],
      RestartUnit: [],
      Reload: [],
    },
  })
  const client = await connect_manager({ bus: fake.bus, owns_bus: true })
  assert.ok(!(client instanceof Error))
  assert.deepEqual(await client.list_units(), ['dbus', 'audio'])
  const record = await client.get_unit('dbus')
  assert.equal(record.name, 'dbus')
  assert.equal(record.pid, 4321)
  assert.equal(record.healthy, true)
  const started = await client.start_unit('dbus')
  assert.equal(started.name, 'dbus')
  assert.ok(fake.calls.some(([kind, member]) => kind === 'call' && member === 'StartUnit'))
  assert.equal((await client.stop_unit('dbus')).name, 'dbus')
  assert.equal((await client.restart_unit('dbus')).name, 'dbus')
  assert.deepEqual(await client.reload(), {})
  await client.close()
  assert.ok(fake.calls.some(([kind]) => kind === 'close'))

  const denying = fake_bus({
    replies: {
      GetUnit: () => Object.assign(new Error('org.dominux.Error.UnknownUnit: ghost'), {
        dbusName: ERRORS.UnknownUnit, name: ERRORS.UnknownUnit,
      }),
      StartUnit: () => Object.assign(new Error('denied'), { dbusName: ERRORS.PermissionDenied }),
    },
  })
  const denied_client = create_manager_client(denying.bus)
  const unknown = await denied_client.get_unit('ghost')
  assert.ok(unknown instanceof Error)
  assert.equal(unknown.code, 'unknown-unit')
  const denied = await denied_client.start_unit('dbus')
  assert.equal(denied.code, 'permission-denied')
  const none = await connect_manager({})
  assert.equal(none.code, 'not-running')
})

await test('the supervisor attaches a supplied manager bus, emits transitions and closes it', async () => {
  const definitions = [
    normalize({ name: 'good', scope: 'session', exec: { binary: 'true' }, ready: 'immediate' }).definition,
    normalize({ name: 'bad', scope: 'session', exec: { binary: 'true' }, ready: 'immediate' }).definition,
  ]
  const plan = build_plan(definitions, { known: definitions })
  assert.equal(plan.ok, true)
  const fake = fake_bus()
  const supervisor = create_supervisor(plan, {
    roots: ROOTS, session_id: 'mgr', control: false, sweep: false,
    ensure_dir: async () => {}, rotate_log: false, write_state: async () => {},
    spawn: async (unit) => (unit.name === 'bad' ? new Error('spawn boom') : fake_child(400)),
    manager: { bus: fake.bus },
  })
  const started = await supervisor.start()
  assert.equal(started.ok, false)
  assert.ok(supervisor.manager() !== null)
  assert.equal(supervisor.manager_error(), null)
  assert.ok(fake.calls.some(([kind, name]) => kind === 'request_name' && name === BUS_NAME))
  await settle()
  const state_signals = fake.signals.filter((item) => item.member === 'UnitStateChanged')
  assert.ok(state_signals.some((item) => item.body[0] === 'good' && item.body[2] === 'active'))
  assert.ok(state_signals.some((item) => item.body[0] === 'bad' && item.body[2] === 'failed'))
  const failed = fake.signals.find((item) => item.member === 'UnitFailed')
  assert.ok(failed !== undefined)
  assert.equal(failed.body[0], 'bad')
  assert.equal(failed.body[1], 'spawn-failed')
  const polled = await supervisor.poll()
  assert.equal(polled, null)
  assert.ok(fake.calls.some(([kind]) => kind === 'pump'))
  await supervisor.stop()
  assert.ok(fake.calls.some(([kind, name]) => kind === 'release_name' && name === BUS_NAME))
  assert.equal(supervisor.manager(), null)
})

await test('a crash loop sets the start-limit state and emits UnitFailed with that reason', async () => {
  const definition = normalize({
    name: 'flappy', scope: 'session', exec: { binary: 'true' }, ready: 'immediate',
    backoff: { initialMs: 1, factor: 1, maxMs: 1 }, startLimit: { count: 2, intervalSec: 60 },
  }).definition
  const plan = build_plan([definition], { known: [definition] })
  const fake = fake_bus()
  const events = create_event_hub()
  const seen = []
  events.subscribe((event) => seen.push(event))
  let child = null
  const supervisor = create_supervisor(plan, {
    roots: ROOTS, session_id: 'mgr', control: false, sweep: false, events,
    ensure_dir: async () => {}, rotate_log: false, write_state: async () => {},
    spawn: async () => { child = fake_child(500 + seen.length); return child },
    manager: { bus: fake.bus },
  })
  await supervisor.start()
  for (let attempt = 0; attempt < 4; attempt++) {
    if (child !== null) child.exit({ code: 1, signal: null, success: false })
    await new Promise((resolve) => setTimeout(resolve, 12))
  }
  const record = supervisor.records().flappy
  assert.equal(record.active, 'failed')
  assert.equal(record.lastError, 'start-limit-hit')
  assert.equal(record.crashLoop, true)
  assert.ok(seen.some((event) => event.type === 'failed' && event.reason === 'start-limit-hit'))
  await settle()
  assert.ok(fake.signals.some((item) => item.member === 'UnitFailed' && item.body[1] === 'start-limit-hit'))
  await supervisor.stop()
  await flush_microtasks()
})
