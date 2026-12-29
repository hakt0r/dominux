import { assert, test } from 'test:runner'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor } from '../src/service/supervisor.js'
import { create_event_hub } from '../src/service/events.js'
import {
  attach_service_manager,
  BUS_NAME,
  connect_manager,
  create_manager_client,
  ERRORS,
  unit_properties,
} from '../src/service/manager/index.js'
import { fake_child, flush_microtasks } from './fixtures/service/helpers.js'
import { control_of, fake_bus, RECORD, ROOTS, settle } from './service-manager-helpers.js'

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
      GetUnit: () =>
        Object.assign(new Error('org.dominux.Error.UnknownUnit: ghost'), {
          dbusName: ERRORS.UnknownUnit,
          name: ERRORS.UnknownUnit,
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
    roots: ROOTS,
    session_id: 'mgr',
    control: false,
    sweep: false,
    ensure_dir: async () => {},
    rotate_log: false,
    write_state: async () => {},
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
    name: 'flappy',
    scope: 'session',
    exec: { binary: 'true' },
    ready: 'immediate',
    backoff: { initialMs: 1, factor: 1, maxMs: 1 },
    startLimit: { count: 2, intervalSec: 60 },
  }).definition
  const plan = build_plan([definition], { known: [definition] })
  const fake = fake_bus()
  const events = create_event_hub()
  const seen = []
  events.subscribe((event) => seen.push(event))
  let child = null
  const supervisor = create_supervisor(plan, {
    roots: ROOTS,
    session_id: 'mgr',
    control: false,
    sweep: false,
    events,
    ensure_dir: async () => {},
    rotate_log: false,
    write_state: async () => {},
    spawn: async () => {
      child = fake_child(500 + seen.length)
      return child
    },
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

await test('the supervisor closes the D-Bus manager before stopping entries including dbus', async () => {
  const definitions = [
    normalize({ name: 'dbus', scope: 'session', exec: { binary: 'true' }, ready: 'immediate' }).definition,
    normalize({
      name: 'worker',
      scope: 'session',
      exec: { binary: 'true' },
      ready: 'immediate',
      after: ['dbus'],
    }).definition,
  ]
  const plan = build_plan(definitions, { known: definitions })
  assert.equal(plan.ok, true)
  const fake = fake_bus()
  const order = []
  const original_emit = fake.bus.emit
  fake.bus.emit = (fields) => {
    order.push(`emit:${fields.member}`)
    return original_emit(fields)
  }
  const original_release = fake.bus.release_name
  fake.bus.release_name = (name) => {
    order.push('manager-release')
    return original_release(name)
  }
  const supervisor = create_supervisor(plan, {
    roots: ROOTS,
    session_id: 'mgr',
    control: false,
    sweep: false,
    ensure_dir: async () => {},
    rotate_log: false,
    write_state: async () => {},
    spawn: async (unit) => {
      const child = fake_child(unit.name === 'dbus' ? 450 : 451)
      if (unit.name === 'dbus') {
        const original = child.kill
        child.kill = (signal) => {
          order.push('dbus-kill')
          return original(signal)
        }
      }
      return child
    },
    manager: { bus: fake.bus },
  })
  await supervisor.start()
  await settle()
  order.length = 0
  await supervisor.stop()
  const released = order.indexOf('manager-release')
  const killed = order.indexOf('dbus-kill')
  assert.ok(released >= 0, JSON.stringify(order))
  assert.ok(killed >= 0, JSON.stringify(order))
  assert.ok(released < killed, JSON.stringify(order))
  assert.ok(!order.slice(released + 1).some((item) => item.startsWith('emit:')), JSON.stringify(order))
})
