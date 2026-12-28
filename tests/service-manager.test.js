import { assert, test } from 'test:runner'
import {
  BUS_NAME,
  decode_unit_properties,
  ERRORS,
  INTERFACE,
  OBJECT_PATH,
  unit_properties,
} from '../src/service/manager/index.js'
import { control_of, error, fake_bus, info, make_manager, RECORD, settle } from './service-manager-helpers.js'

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
    control: control_of({
      start: async () => {
        started += 1
        return { ...RECORD }
      },
    }),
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
