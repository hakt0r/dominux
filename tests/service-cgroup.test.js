import { assert, test } from 'test:runner'
import { create_cgroup, detect_cgroup, limit_entries, parse_self_cgroup } from '../src/service/cgroup.js'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor } from '../src/service/supervisor.js'
import { fake_child, fake_clock, flush_microtasks } from './fixtures/service/helpers.js'

const error_of = (code) => Object.assign(new Error(code), { code })

const fake_fs = (initial = {}) => {
  const files = new Map(Object.entries(initial.files ?? {}))
  const dirs = new Set(initial.dirs ?? [])
  const stat_map = new Map(Object.entries(initial.stats ?? {}))
  const writes = []
  const made = []
  const removed = []
  return {
    files,
    dirs,
    writes,
    made,
    removed,
    readFile: async (path) => {
      if (files.has(path)) return files.get(path)
      return error_of('ENOENT')
    },
    writeFile: async (path, text) => {
      writes.push([path, String(text)])
      files.set(path, String(text))
      return null
    },
    mkdir: async (path) => {
      made.push(path)
      dirs.add(path)
      return null
    },
    stat: async (path) => {
      if (stat_map.has(path)) return stat_map.get(path)
      if (dirs.has(path)) return { mode: 0o40700, uid: 1000, gid: 1000, is_dir: true }
      if (files.has(path)) return { mode: 0o100600, uid: 1000, gid: 1000, is_file: true }
      return error_of('ENOENT')
    },
    remove: async (path) => {
      removed.push(path)
      dirs.delete(path)
      return null
    },
  }
}

const delegated_fs = (extra = {}) => {
  const own = '/cg/user.slice/user-1000.slice/session-1.scope/dominux.service'
  const files = {
    '/cg/cgroup.controllers': 'cpu memory pids\n',
    '/proc/self/cgroup': '0::/user.slice/user-1000.slice/session-1.scope/dominux.service\n',
    '/proc/self/status': 'Uid:\t1000\t1000\t1000\t1000\n',
    '/proc/self/stat': '999 (test) S 1 1\n',
    ...(extra.files ?? {}),
  }
  const stats = {
    [own]: { mode: 0o40700, uid: 1000, gid: 1000, is_dir: true },
    [`${own}/cgroup.procs`]: { mode: 0o100600, uid: 1000, gid: 1000, is_file: true },
    ...(extra.stats ?? {}),
  }
  return { own, fs: fake_fs({ files, stats, dirs: [own] }) }
}

const audio_definition = () =>
  normalize({
    name: 'audio',
    scope: 'session',
    exec: { builtin: 'audio' },
    ready: 'immediate',
    cgroup: { memoryMax: '256M', memoryHigh: '128M', tasksMax: 64, cpuWeight: 250 },
  }).definition

await test('self cgroup parsing and limit file mapping are pure', () => {
  assert.equal(parse_self_cgroup('0::/user.slice/session-1.scope\n'), '/user.slice/session-1.scope')
  assert.equal(parse_self_cgroup('4:memory:/legacy\n'), null)
  assert.deepEqual(limit_entries({ memoryMax: '1G', memoryHigh: '512M', tasksMax: 128, cpuWeight: 200 }), [
    { key: 'memoryMax', file: 'memory.max', value: '1G' },
    { key: 'memoryHigh', file: 'memory.high', value: '512M' },
    { key: 'tasksMax', file: 'pids.max', value: '128' },
    { key: 'cpuWeight', file: 'cpu.weight', value: '200' },
  ])
})

await test('delegated cgroups detect, create, write limits, add pids and sweep', async () => {
  const { own, fs } = delegated_fs()
  const detected = await detect_cgroup({ root: '/cg', fs, uid: 1000 })
  assert.equal(detected.available, true)
  assert.equal(detected.mode, 'delegated')
  assert.equal(detected.delegated, true)
  assert.equal(detected.base, own)
  const adapter = await create_cgroup(audio_definition(), { root: '/cg', fs, uid: 1000 })
  assert.ok(adapter !== null)
  assert.equal(adapter.path ?? adapter.dir, `${own}/dominux-audio.service`)
  assert.equal(await adapter.ensure(), null)
  assert.ok(fs.made.includes(`${own}/dominux-audio.service`))
  assert.equal(await adapter.apply_limits(), null)
  const written = Object.fromEntries(fs.writes.map(([path, text]) => [path.slice(path.lastIndexOf('/') + 1), text]))
  assert.equal(written['memory.max'], '256M\n')
  assert.equal(written['memory.high'], '128M\n')
  assert.equal(written['pids.max'], '64\n')
  assert.equal(written['cpu.weight'], '250\n')
  assert.equal(await adapter.add_pid(4321), null)
  const procs = fs.writes.find(([path]) => path.endsWith('/cgroup.procs'))
  assert.deepEqual(procs, [`${own}/dominux-audio.service/cgroup.procs`, '4321\n'])
  assert.deepEqual(await adapter.pids(), [4321])
  fs.files.set(`${own}/dominux-audio.service/cgroup.procs`, '4321\n5678\n999\n')
  const kills = []
  const killed = await adapter.sweep('SIGKILL', { kill: async (pids, signal) => kills.push({ pids, signal }) })
  assert.deepEqual(killed, [4321, 5678])
  assert.deepEqual(kills, [{ pids: [4321, 5678], signal: 'SIGKILL' }])
  assert.equal(await adapter.remove(), null)
  assert.ok(fs.removed.includes(`${own}/dominux-audio.service`))
})

await test('root mode creates the scope slice directory under the cgroup root', async () => {
  const fs = fake_fs({
    files: {
      '/cg/cgroup.controllers': 'cpu memory pids\n',
      '/proc/self/cgroup': '0::/\n',
      '/proc/self/status': 'Uid:\t0\t0\t0\t0\n',
    },
  })
  fs.dirs.add('/cg')
  const status = await detect_cgroup({ root: '/cg', fs, uid: 0 })
  assert.equal(status.mode, 'root')
  const definition = normalize({
    name: 'bluetooth',
    scope: 'system',
    exec: { builtin: 'bluetooth' },
    ready: 'immediate',
    cgroup: { memoryMax: '64M' },
  }).definition
  const adapter = await create_cgroup(definition, { root: '/cg', fs, uid: 0 })
  assert.equal(adapter.dir, '/cg/dominux-system.slice/dominux-bluetooth.service')
  assert.equal(await adapter.ensure(), null)
  assert.deepEqual(fs.made, ['/cg/dominux-system.slice', '/cg/dominux-system.slice/dominux-bluetooth.service'])
})

await test('non-delegated hosts return null while read-only mounts return a safe no-op adapter', async () => {
  const fs = fake_fs({
    files: {
      '/cg/cgroup.controllers': 'cpu memory pids\n',
      '/proc/self/cgroup': '0::/user.slice/other.scope\n',
      '/proc/self/status': 'Uid:\t1000\t1000\t1000\t1000\n',
    },
  })
  const none = await detect_cgroup({ root: '/cg', fs, uid: 1000 })
  assert.equal(none.mode, 'none')
  assert.equal(await create_cgroup(audio_definition(), { root: '/cg', fs, uid: 1000 }), null)

  const ro_own = '/cg/user.slice/other.scope'
  const ro = fake_fs({
    files: {
      '/cg/cgroup.controllers': 'cpu memory pids\n',
      '/proc/self/cgroup': '0::/user.slice/other.scope\n',
      '/proc/self/status': 'Uid:\t0\t0\t0\t0\n',
    },
    stats: {
      [ro_own]: { mode: 0o40555, uid: 0, gid: 0, is_dir: true },
      [`${ro_own}/cgroup.procs`]: { mode: 0o100444, uid: 0, gid: 0, is_file: true },
    },
  })
  ro.dirs.add(ro_own)
  const read_only = await detect_cgroup({ root: '/cg', fs: ro, uid: 0 })
  assert.equal(read_only.mode, 'read-only')
  const adapter = await create_cgroup(audio_definition(), { root: '/cg', fs: ro, uid: 0 })
  assert.ok(adapter !== null)
  assert.equal(adapter.read_only, true)
  assert.equal(await adapter.ensure(), null)
  assert.equal(await adapter.apply_limits(), null)
  assert.equal(await adapter.add_pid(12), null)
  assert.deepEqual(await adapter.sweep(), [])
  assert.deepEqual(ro.writes, [])
  assert.deepEqual(ro.made, [])
})

await test('the supervisor uses an available adapter and continues when there is none', async () => {
  const definition =
    normalize({ name: 'worker', scope: 'session', exec: { binary: 'true' }, ready: 'immediate' }).definition
  const plan = build_plan([definition], { known: [definition] })
  const roots = {
    scope: 'session',
    session_id: 't',
    runtime: '/tmp/cg-run',
    state: '/tmp/cg-state',
    log: '/tmp/cg-log',
  }
  const calls = []
  const adapter = {
    ensure: async () => {
      calls.push('ensure')
    },
    apply_limits: async () => {
      calls.push('limits')
    },
    add_pid: async (pid) => {
      calls.push(`pid:${pid}`)
    },
    sweep: async (signal) => {
      calls.push(`sweep:${signal}`)
    },
    remove: async () => {
      calls.push('remove')
    },
  }
  const supervisor = create_supervisor(plan, {
    roots,
    session_id: 't',
    clock: fake_clock(),
    ensure_dir: async () => {},
    rotate_log: false,
    write_state: async () => {},
    bind_sockets: false,
    bind_notify: false,
    control: false,
    sweep: true,
    spawn: async () => fake_child(77),
    cgroup_factory: async () => adapter,
  })
  await supervisor.start()
  await flush_microtasks()
  assert.ok(calls.includes('ensure'))
  assert.ok(calls.includes('limits'))
  assert.ok(calls.includes('pid:77'))
  await supervisor.stop()
  assert.ok(calls.includes('sweep:SIGKILL'))
  assert.ok(calls.includes('remove'))

  const fallback = create_supervisor(plan, {
    roots,
    session_id: 't',
    clock: fake_clock(),
    ensure_dir: async () => {},
    rotate_log: false,
    write_state: async () => {},
    bind_sockets: false,
    bind_notify: false,
    control: false,
    sweep: true,
    spawn: async () => fake_child(78),
    cgroup_factory: async () => null,
  })
  const started = await fallback.start()
  assert.equal(started.ok, true)
  assert.equal(fallback.records().worker.active, 'active')
  await fallback.stop()
})
