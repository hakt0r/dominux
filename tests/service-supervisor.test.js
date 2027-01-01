import { assert, test } from 'test:runner'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor, result_code } from '../src/service/supervisor.js'
import { fake_child, fake_clock, flush_microtasks } from './fixtures/service/helpers.js'

const ROOTS = Object.freeze({
  scope: 'session',
  session_id: 'test',
  runtime: '/run/dominux-test',
  state: '/state/dominux-test',
  log: '/log/dominux-test',
})

const definitions_of = (defs) =>
  defs.map((raw) => {
    const normalized = normalize({ scope: 'session', exec: { binary: 'true' }, ready: 'immediate', ...raw })
    assert.equal(normalized.ok, true, `${raw.name}: ${JSON.stringify(normalized.errors)}`)
    return normalized.definition
  })

const until = async (predicate) => {
  for (let index = 0; index < 400; index++) {
    if (predicate()) return true
    await flush_microtasks()
  }
  return predicate()
}

const harness = (raw_defs, options = {}) => {
  const definitions = definitions_of(raw_defs)
  const plan = build_plan(definitions, { known: definitions })
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  const clock = fake_clock()
  const spawned = []
  const killed = []
  const children = new Map()
  const docs = []
  const errors = options.errors ?? new Map()
  const spawn = async (unit, context) => {
    spawned.push({ name: unit.name, unit, context })
    if (errors.has(unit.name)) return errors.get(unit.name)
    if (options.on_spawn !== undefined) {
      const custom = options.on_spawn(unit, spawned.length, context)
      if (custom !== undefined) return custom
    }
    const child = fake_child(100 + spawned.length, options.child_options ?? {})
    const original_kill = child.kill
    child.kill = (signal) => {
      killed.push({ name: unit.name, signal })
      return original_kill(signal)
    }
    if (!children.has(unit.name)) children.set(unit.name, [])
    children.get(unit.name).push(child)
    return child
  }
  const supervisor = create_supervisor(plan, {
    roots: ROOTS,
    session: 'test',
    session_id: 'test',
    clock,
    spawn,
    ensure_dir: async () => {},
    rotate_log: false,
    write_state: async (doc) => {
      docs.push(doc)
    },
    sweep: false,
    bind_sockets: false,
    bind_notify: false,
    control: false,
    ...options.supervisor,
  })
  return { supervisor, plan, clock, spawned, killed, children, docs, definitions }
}

const child_of = (ctx, name, index = 0) => {
  const list = ctx.children.get(name)
  assert.ok(list !== undefined && list.length > index, `no child for ${name}[${index}]`)
  return list[index]
}

await test('starts in dependency order, writes state, and stops in reverse order', async () => {
  const ctx = harness([
    { name: 'alpha' },
    { name: 'beta', after: ['alpha'] },
    { name: 'gamma', requires: ['beta'] },
  ])
  const started = await ctx.supervisor.start()
  assert.equal(started.ok, true)
  assert.deepEqual(ctx.spawned.map((item) => item.name), ['alpha', 'beta', 'gamma'])
  const doc = ctx.docs.at(-1)
  assert.equal(doc.version, 1)
  assert.equal(doc.session, 'test')
  assert.equal(doc.units.gamma.active, 'active')
  assert.equal(doc.units.gamma.manager, 'session')
  assert.equal(ctx.spawned[0].context.env.DOMINUX_SERVICE, 'alpha')
  assert.equal(ctx.spawned[0].context.env.DOMINUX_RUNTIME_DIR, ROOTS.runtime)
  await ctx.supervisor.stop()
  assert.deepEqual(ctx.killed.map((item) => item.name), ['gamma', 'beta', 'alpha'])
  assert.equal(ctx.supervisor.records().alpha.active, 'inactive')
})

await test('notify readiness transitions to active and records status', async () => {
  const ctx = harness([{ name: 'dbus', exec: { builtin: 'dbus' }, ready: 'notify' }])
  let settled = false
  const starting = ctx.supervisor.start().then((value) => {
    settled = true
    return value
  })
  await until(() => ctx.spawned.length === 1)
  assert.equal(settled, false, 'waits for READY=1')
  assert.equal(ctx.supervisor.records().dbus.active, 'activating')
  assert.equal(ctx.supervisor.notify('dbus', 'READY=1'), true)
  const result = await starting
  assert.equal(result.ok, true)
  assert.equal(ctx.supervisor.records().dbus.active, 'active')
  assert.equal(ctx.supervisor.records().dbus.ready, true)
  ctx.supervisor.notify('dbus', 'STATUS=serving clients')
  await flush_microtasks()
  assert.equal(ctx.supervisor.records().dbus.status, 'serving clients')
  await ctx.supervisor.stop()
})

await test('notify readiness times out to failed readiness-timeout', async () => {
  const ctx = harness([{ name: 'dbus', exec: { builtin: 'dbus' }, ready: 'notify', readyTimeoutSec: 1, restart: 'no' }])
  const starting = ctx.supervisor.start()
  await until(() => ctx.spawned.length === 1)
  await ctx.clock.advance(1000)
  const result = await starting
  assert.ok(result.failed.includes('dbus'))
  const record = ctx.supervisor.records().dbus
  assert.equal(record.active, 'failed')
  assert.equal(record.lastError, 'readiness-timeout')
  assert.deepEqual(child_of(ctx, 'dbus').kills, ['SIGTERM'])
})

await test('socket readiness probes the resolved runtime path and activates', async () => {
  const seen = []
  let onChange = null
  const ctx = harness([{ name: 'dbus', ready: 'socket', sockets: [{ name: 'bus', path: 'bus' }] }], {
    supervisor: {
      probe: {
        socket: async (path) => {
          seen.push(path)
          return seen.length >= 2
        },
        watch: (entry, context) => {
          onChange = context.onChange
          return () => {}
        },
      },
    },
  })
  const starting = ctx.supervisor.start()
  await until(() => seen.length >= 1)
  assert.equal(seen[0], `${ROOTS.runtime}/bus`)
  await until(() => onChange !== null)
  onChange()
  const result = await starting
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(ctx.supervisor.records().dbus.active, 'active')
  await ctx.supervisor.stop()
})

await test('restart honours exponential backoff and hits start-limit', async () => {
  const ctx = harness([{
    name: 'audio',
    restart: 'on-failure',
    backoff: { initialMs: 100, factor: 2, maxMs: 400 },
    startLimit: { count: 3, intervalSec: 10 },
  }])
  await ctx.supervisor.start()
  assert.equal(ctx.spawned.length, 1)
  child_of(ctx, 'audio', 0).exit({ code: 1, signal: null, success: false })
  await flush_microtasks()
  assert.equal(ctx.supervisor.records().audio.sub, 'auto-restart')
  await ctx.clock.advance(99)
  assert.equal(ctx.spawned.length, 1)
  await ctx.clock.advance(1)
  assert.equal(ctx.spawned.length, 2)
  assert.equal(ctx.supervisor.records().audio.restarts, 1)
  child_of(ctx, 'audio', 1).exit({ code: 1, signal: null, success: false })
  await flush_microtasks()
  await ctx.clock.advance(199)
  assert.equal(ctx.spawned.length, 2)
  await ctx.clock.advance(1)
  assert.equal(ctx.spawned.length, 3)
  assert.equal(ctx.supervisor.records().audio.restarts, 2)
  child_of(ctx, 'audio', 2).exit({ code: 1, signal: null, success: false })
  await flush_microtasks()
  await ctx.clock.advance(1000)
  assert.equal(ctx.spawned.length, 3)
  const record = ctx.supervisor.records().audio
  assert.equal(record.active, 'failed')
  assert.equal(record.lastError, 'start-limit-hit')
})

await test('a fatal session unit ends the coordinator and stops the rest', async () => {
  const ctx = harness([
    { name: 'server', kind: 'session', fatal: true },
    { name: 'worker' },
  ])
  const running = ctx.supervisor.run()
  await until(() => ctx.spawned.length === 2)
  child_of(ctx, 'server').exit({ code: 3, signal: null, success: false })
  const result = await running
  assert.equal(result.stopped, false)
  assert.equal(result.reason, 'fatal')
  assert.equal(result.unit, 'server')
  assert.equal(result.status.code, 3)
  assert.equal(result_code(result, false), 3)
  assert.equal(result_code(result, true), 1)
  assert.deepEqual(ctx.killed.map((item) => item.name), ['worker'])
  assert.equal(ctx.supervisor.records().server.active, 'failed')
  assert.equal(ctx.supervisor.records().server.lastError, 'exit-code')
})

await test('stop escalates SIGTERM to SIGKILL after stopTimeoutSec', async () => {
  const ctx = harness([{ name: 'stubborn', stopTimeoutSec: 0.5 }], { child_options: { ignore_sigterm: true } })
  await ctx.supervisor.start()
  const stopping = ctx.supervisor.stop()
  await flush_microtasks()
  assert.deepEqual(ctx.killed, [{ name: 'stubborn', signal: 'SIGTERM' }])
  await ctx.clock.advance(499)
  assert.deepEqual(ctx.killed.map((item) => item.signal), ['SIGTERM'])
  await ctx.clock.advance(1)
  await flush_microtasks()
  await stopping
  assert.deepEqual(ctx.killed.map((item) => item.signal), ['SIGTERM', 'SIGKILL'])
  assert.equal(ctx.supervisor.records().stubborn.exitSignal, 'SIGKILL')
  assert.equal(ctx.supervisor.records().stubborn.active, 'inactive')
})

await test('requires failure propagates while wants is best effort', async () => {
  const ctx = harness([
    { name: 'broken' },
    { name: 'needs', requires: ['broken'] },
    { name: 'likes', wants: ['broken'] },
  ], { errors: new Map([['broken', new Error('spawn boom')]]) })
  const started = await ctx.supervisor.start()
  assert.equal(started.ok, false)
  assert.deepEqual(started.failed, ['broken', 'needs'])
  assert.equal(ctx.supervisor.records().broken.lastError, 'spawn-failed')
  assert.equal(ctx.supervisor.records().needs.lastError, 'dependency-failed')
  assert.equal(ctx.supervisor.records().likes.active, 'active')
  assert.ok(!ctx.spawned.some((item) => item.name === 'needs'))
  await ctx.supervisor.stop()
})

await test('attach passes sweep:false and never sweeps the cgroup', async () => {
  const calls = []
  const ctx = harness([{ name: 'worker' }], {
    supervisor: {
      sweep: false,
      cgroup_sweep: async (signal) => {
        calls.push(signal)
      },
    },
  })
  await ctx.supervisor.start()
  await ctx.supervisor.stop()
  assert.deepEqual(calls, [])
  const normal = harness([{ name: 'worker' }], {
    supervisor: {
      sweep: true,
      cgroup_sweep: async (signal) => {
        calls.push(signal)
      },
    },
  })
  await normal.supervisor.start()
  await normal.supervisor.stop()
  assert.deepEqual(calls, ['SIGKILL'])
})

await test('dbus-name readiness activates when the probe reports ownership', async () => {
  const seen = []
  let onChange = null
  const ctx = harness([{
    name: 'notify',
    ready: 'dbus-name',
    readyName: 'org.freedesktop.Notifications',
    readyBus: 'system',
  }], {
    supervisor: {
      probe: {
        dbus_name: async (name, bus) => {
          seen.push([name, bus])
          return seen.length >= 2
        },
        watch: (entry, context) => {
          onChange = context.onChange
          return () => {}
        },
      },
    },
  })
  const starting = ctx.supervisor.start()
  await until(() => seen.length >= 1)
  await until(() => onChange !== null)
  onChange()
  const result = await starting
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(seen[0], ['org.freedesktop.Notifications', 'system'])
  assert.equal(ctx.supervisor.records().notify.active, 'active')
  assert.equal(ctx.supervisor.records().notify.ready, true)
  await ctx.supervisor.stop()
})

await test('dbus-name readiness treats probe errors as not ready and times out', async () => {
  const ctx = harness([{
    name: 'sni',
    ready: 'dbus-name',
    readyName: 'org.kde.StatusNotifierWatcher',
    readyBus: 'session',
    readyTimeoutSec: 1,
    restart: 'no',
  }], {
    supervisor: {
      probe: {
        dbus_name: async () => {
          throw new Error('org.freedesktop.DBus.Error.NoReply')
        },
      },
    },
  })
  const starting = ctx.supervisor.start()
  await until(() => ctx.spawned.length === 1)
  await ctx.clock.advance(1000)
  const result = await starting
  assert.ok(result.failed.includes('sni'))
  assert.equal(ctx.supervisor.records().sni.active, 'failed')
  assert.equal(ctx.supervisor.records().sni.lastError, 'readiness-timeout')
})

await test('default dbus-name readiness uses the runtime session bus and closes it on stop', async () => {
  const seen = []
  let closed = 0
  const ctx = harness([{ name: 'notify', ready: 'dbus-name', readyName: 'org.freedesktop.Notifications' }], {
    supervisor: {
      dbus_env: {},
      dbus_connect: async ({ address, timeout }) => {
        seen.push([address, timeout])
        return {
          connected: true,
          async call(request) {
            return [request.body[0] === 'org.freedesktop.Notifications']
          },
          async close() {
            closed += 1
          },
        }
      },
    },
  })
  const result = await ctx.supervisor.start()
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(seen, [[`unix:path=${ROOTS.runtime}/bus`, 1000]])
  assert.equal(ctx.supervisor.records().notify.active, 'active')
  assert.equal(ctx.supervisor.records().notify.ready, true)
  await ctx.supervisor.stop()
  assert.equal(closed, 1)
})
