// boot — the log ring, systemd progress mapping, current-unit derivation and
// the /proc identity block the splash masthead shows.

import { assert, test } from 'test:runner'
import {
  create_boot,
  create_line_ring,
  label_of,
  normalise_line,
  parse_uptime,
  progress_of,
  SYSTEMD_CAP,
} from '../src/server/boot.js'

const unit = (name, active) => ({ name, active })
const no_read = () => Promise.resolve('')
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const job = (unitName, kind, state) => ({ unit: unitName, kind, state })

const create = (status, units = () => ({ units: [] }), available = () => true, extra = {}) =>
  create_boot({ status, units, available, now: () => 0, read: no_read, ...extra })

await test('the ring keeps the last lines and a monotonic sequence', () => {
  const ring = create_line_ring(3)
  for (const line of ['one', 'two', 'three', 'four']) ring.push(line)
  assert.equal(ring.size, 3)
  assert.deepEqual(ring.lines(), ['two', 'three', 'four'])
  assert.equal(ring.seq, 4)
})

await test('a line is normalised before it enters the ring', () => {
  assert.equal(normalise_line('\u001b[32mStarted   foo\u001b[0m\r\n'), 'Started   foo')
  assert.equal(normalise_line('first\nsecond'), 'first second')
  assert.equal(normalise_line('   '), '')
  const ring = create_line_ring(4)
  assert.equal(ring.push('   '), null, 'a blank line is not a line')
  assert.equal(ring.seq, 0)
})

await test('progress is one only when the manager is up', () => {
  assert.equal(progress_of({ state: 'running' }), 1)
  assert.equal(progress_of({ state: 'degraded' }), 1)
  assert.equal(progress_of({ state: 'starting', active: 3, activating: 1 }), 0.75)
  assert.equal(progress_of({ state: 'starting', active: 2, jobs: 2 }), 0.5)
  assert.equal(progress_of({ state: 'starting' }), 0)
  assert.equal(progress_of({ state: 'offline', active: 9 }), 0)
  assert.equal(progress_of({ state: 'starting', active: 99, activating: 1 }), SYSTEMD_CAP)
})

await test('a running manager with active units is complete', () => {
  const boot = create(
    () => ({ state: 'running', jobs: [] }),
    () => ({ units: [unit('a.service', 'active'), unit('b.service', 'active')] }),
  )
  const snapshot = boot.update(0)
  assert.equal(snapshot.mode, 'systemd')
  assert.equal(snapshot.progress, 1)
  assert.equal(snapshot.label, 'ready')
  assert.equal(snapshot.current, 'ready')
  assert.deepEqual(snapshot.lines, [])
})

await test('the activating/active ratio drives progress while starting', () => {
  let units = { units: [unit('a.service', 'active'), unit('b.service', 'activating')] }
  const boot = create(() => ({ state: 'starting', jobs: [] }), () => units)
  assert.equal(boot.update(0).progress, 0.5)
  units = { units: [unit('a.service', 'active'), unit('b.service', 'active')] }
  assert.equal(boot.update(1000).progress, SYSTEMD_CAP, 'active units do not reach one without the manager state')
})

await test('pushed lines land in the snapshot and bump the sequence', () => {
  const boot = create(() => ({ state: 'starting', jobs: [] }))
  boot.push('Linux version 6.1')
  boot.push('Started sshd.service')
  const snapshot = boot.update(0)
  assert.deepEqual(snapshot.lines, ['Linux version 6.1', 'Started sshd.service'])
  assert.equal(snapshot.seq, 2)
})

await test('the current unit is the running systemd job', () => {
  const boot = create(
    () => ({ state: 'starting', jobs: [job('NetworkManager.service', 'start', 'running')] }),
    () => ({ units: [unit('a.service', 'active')] }),
  )
  const snapshot = boot.update(0)
  assert.equal(snapshot.current, 'Starting NetworkManager.service')
  assert.equal(snapshot.label, snapshot.current)
})

await test('without a job the activating unit becomes the current line', () => {
  const boot = create(
    () => ({ state: 'starting', jobs: [] }),
    () => ({ units: [unit('sshd.service', 'activating'), unit('a.service', 'active')] }),
  )
  assert.equal(boot.update(0).current, 'Starting sshd.service')
})

await test('the last meaningful line is the fallback current line', () => {
  const boot = create(() => ({ state: 'starting', jobs: [] }))
  boot.push('[    0.104122] ACPI: Core revision 20240827')
  boot.push('Started systemd-udevd.service.')
  assert.equal(boot.update(0).current, 'Started systemd-udevd.service.')
  boot.push('[    1.204771] i915 0000:00:02.0: [drm] VT-d active for gfx access')
  assert.equal(
    boot.update(0).current,
    'Started systemd-udevd.service.',
    'a trailing kernel line is not the current unit',
  )
})

await test('the console path uses the last line for the current state', () => {
  const boot = create_boot({ available: () => false, read: no_read })
  boot.push('Linux version 6.1')
  boot.push('Starting i3...')
  const snapshot = boot.update(0)
  assert.equal(snapshot.mode, 'console')
  assert.equal(snapshot.current, 'Starting i3...')
  assert.equal(snapshot.label, 'Starting i3...')
})

await test('the console path has no generic label before its first line', () => {
  const boot = create_boot({ available: () => false, read: no_read })
  const snapshot = boot.snapshot(0)
  assert.equal(snapshot.current, '')
  assert.equal(snapshot.label, '')
})

await test('elapsed is measured from the boot model start', () => {
  const boot = create_boot({ available: () => false, now: () => 1000, read: no_read, started_at: 1000 })
  assert.equal(boot.snapshot(1000).elapsed, 0)
  assert.equal(boot.snapshot(4500).elapsed, 3.5)
})

await test('host, kernel and uptime are read at most once a second', async () => {
  let reads = 0
  const read = (path) => {
    reads += 1
    if (path.endsWith('hostname')) return Promise.resolve('host3\n')
    if (path.endsWith('osrelease')) return Promise.resolve('6.12.9-dominux\n')
    return Promise.resolve('1234.5 999.0\n')
  }
  const boot = create_boot({ available: () => false, now: () => 0, read })
  boot.update(0)
  await settle()
  const snapshot = boot.snapshot(0)
  assert.equal(snapshot.host, 'host3')
  assert.equal(snapshot.kernel, '6.12.9-dominux')
  assert.equal(snapshot.uptime, 1234.5)
  const first = reads
  boot.update(400)
  await settle()
  assert.equal(reads, first, 'a sub-second update reads nothing')
  boot.update(1000)
  await settle()
  assert.equal(reads, first + 3, 'the next second reads the three files once')
})

await test('parse_uptime keeps the seconds field only', () => {
  assert.equal(parse_uptime('1234.5 999.0\n'), 1234.5)
  assert.equal(parse_uptime('nonsense'), 0)
})

await test('status and units are polled at most once a second', () => {
  let calls = 0
  const boot = create(() => {
    calls += 1
    return { state: 'starting', jobs: [] }
  })
  boot.update(0)
  boot.update(400)
  boot.update(999)
  assert.equal(calls, 1)
  boot.update(1000)
  assert.equal(calls, 2)
})

await test('a failing poll freezes the last snapshot', () => {
  let healthy = true
  const boot = create(() => {
    if (!healthy) throw new Error('bus went away')
    return { state: 'starting', jobs: [] }
  }, () => ({ units: [unit('a.service', 'active')] }))
  const before = boot.update(0)
  healthy = false
  assert.deepEqual({ ...boot.update(1000), elapsed: 0 }, before, 'only the clock advances after a failed poll')
})

await test('the units snapshot exposes the last active/activating counts', () => {
  const boot = create(
    () => ({ state: 'starting', jobs: [] }),
    () => ({ units: [unit('a.service', 'active'), unit('b.service', 'activating'), unit('c.service', 'failed')] }),
  )
  boot.update(0)
  const units = boot.units_snapshot()
  assert.equal(units.active, 1)
  assert.equal(units.activating, 1)
  assert.equal(units.units.length, 3)
})

await test('without systemd the progress is console activity, capped below one', () => {
  const boot = create_boot({ available: () => false, read: no_read, activity_lines: 10, activity_cap: 0.8 })
  assert.equal(boot.update(0).mode, 'console')
  assert.equal(boot.update(0).progress, 0)
  for (let index = 0; index < 30; index++) boot.push(`line ${index}`)
  const snapshot = boot.update(0)
  assert.equal(snapshot.progress, 0.8)
  assert.equal(snapshot.lines.length, 30)
})

await test('ready completes the model and dismisses it', () => {
  const boot = create_boot({ available: () => false, read: no_read })
  boot.update(0)
  assert.equal(boot.ready(), true)
  assert.equal(boot.dismissed, true)
  assert.equal(boot.reason, 'ready')
  const snapshot = boot.snapshot()
  assert.equal(snapshot.progress, 1)
  assert.equal(snapshot.label, 'ready')
  assert.equal(snapshot.current, 'ready')
})

await test('dismiss is idempotent and stops polling', () => {
  let calls = 0
  const boot = create(() => {
    calls += 1
    return { state: 'starting', jobs: [] }
  })
  boot.update(0)
  assert.equal(boot.dismiss('map'), true)
  assert.equal(boot.dismiss('again'), true)
  boot.update(2000)
  assert.equal(calls, 1, 'a dismissed model never polls again')
  assert.equal(boot.reason, 'map')
})

await test('state labels stay speaking, and a booting manager has no generic label', () => {
  assert.equal(label_of('running'), 'ready')
  assert.equal(label_of('starting'), '')
  assert.equal(label_of('maintenance'), 'maintenance')
})
