// tray energy governors — cpufreq sysfs state and switching through pure,
// injectable readers and writers; no sysfs is touched in tests.

import { assert, test } from 'test:runner'
import { read_governors, set_governor, unavailable_governors } from '../src/tray/energy/governor.js'
import { CPUFREQ_PATH, read_cpufreq, write_governor } from '../src/tray/energy/sysfs.js'

const raw = (overrides = {}) => ({
  policies: [{ policy: 'policy0', current: 'powersave' }, { policy: 'policy1', current: 'powersave' }],
  available: ['performance', 'powersave'],
  active: 'powersave',
  writable: true,
  ...overrides,
})

test('read_governors normalizes cpufreq policies and labels', async () => {
  const governors = await read_governors({ read_fallback: async () => raw() })
  assert.deepEqual(governors, {
    available: true,
    source: 'sysfs',
    active: 'powersave',
    governors: [
      { id: 'performance', label: 'Performance' },
      { id: 'powersave', label: 'Powersave' },
    ],
    policies: [
      { policy: 'policy0', active: 'powersave' },
      { policy: 'policy1', active: 'powersave' },
    ],
    readonly: false,
    error: '',
  })
})

test('a mixed policy state has no active selector and a read-only state is marked', async () => {
  const mixed = await read_governors({
    read_fallback: async () => raw({
      policies: [{ policy: 'policy0', current: 'performance' }, { policy: 'policy1', current: 'powersave' }],
      active: '',
      writable: false,
    }),
  })
  assert.equal(mixed.active, '')
  assert.equal(mixed.readonly, true)
  assert.deepEqual(mixed.policies.map((entry) => entry.active), ['performance', 'powersave'])
})

test('missing or failing cpufreq yields an unavailable record', async () => {
  assert.deepEqual(await read_governors({ read_fallback: async () => null }), unavailable_governors())
  assert.deepEqual(await read_governors({
    read_fallback: async () => {
      throw new Error('EACCES')
    },
  }), unavailable_governors('EACCES'))
  assert.equal((await read_governors({ read_fallback: async () => ({ policies: [] }) })).available, false)
})

test('set_governor validates the id, read-only state and writer result', async () => {
  const governors = await read_governors({ read_fallback: async () => raw() })
  const written = []
  assert.equal(await set_governor('performance', governors, {
    write: async (id) => {
      written.push(id)
      return null
    },
  }), null)
  assert.deepEqual(written, ['performance'])
  assert.equal((await set_governor('turbo', governors, { write: async () => null })).message, 'unknown governor: turbo')
  assert.equal((await set_governor('powersave', { ...governors, readonly: true }, {
    write: async () => null,
  })).message, 'CPU governors are read-only')
  assert.equal((await set_governor('powersave', unavailable_governors())).message, 'CPU governors unavailable')
  const failed = await set_governor('powersave', governors, {
    write: async () => new Error('permission denied'),
  })
  assert.equal(failed.message, 'permission denied')
})

test('read_cpufreq orders policies and unions their available governors', async () => {
  const files = new Map([
    [`${CPUFREQ_PATH}/policy0/scaling_governor`, 'powersave'],
    [`${CPUFREQ_PATH}/policy0/scaling_available_governors`, 'performance powersave'],
    [`${CPUFREQ_PATH}/policy10/scaling_governor`, 'powersave'],
    [`${CPUFREQ_PATH}/policy10/scaling_available_governors`, 'performance powersave'],
  ])
  const raw_state = await read_cpufreq({
    read_dir: async () => ['policy10', 'cpu_capacity', 'policy0'],
    read: async (path) => files.get(path) ?? null,
  })
  assert.deepEqual(raw_state, {
    policies: [
      { policy: 'policy0', current: 'powersave' },
      { policy: 'policy10', current: 'powersave' },
    ],
    available: ['performance', 'powersave'],
    active: 'powersave',
    writable: true,
  })
  assert.equal(await read_cpufreq({
    read_dir: async () => [],
    read: async () => null,
  }), null)
})

test('read_cpufreq accepts readDir entry records and a synchronous listing', async () => {
  const files = new Map([
    [`${CPUFREQ_PATH}/policy0/scaling_governor`, 'performance'],
    [`${CPUFREQ_PATH}/policy0/scaling_available_governors`, 'performance powersave'],
  ])
  const raw_state = await read_cpufreq({
    read_dir: () => [{ name: 'policy0', kind: 'dir' }, { name: 'boost', kind: 'file' }],
    read: (path) => Promise.resolve(files.get(path) ?? null),
  })
  assert.deepEqual(raw_state.policies, [{ policy: 'policy0', current: 'performance' }])
  assert.equal(raw_state.active, 'performance')
})

test('write_governor writes every policy and surfaces the first failure', async () => {
  const written = []
  const paths = ['policy0', 'policy1']
  assert.equal(await write_governor('performance', {
    policies: paths,
    write: async (path, value) => {
      written.push([path, value])
      return null
    },
  }), null)
  assert.deepEqual(written, [
    [`${CPUFREQ_PATH}/policy0/scaling_governor`, 'performance'],
    [`${CPUFREQ_PATH}/policy1/scaling_governor`, 'performance'],
  ])
  const denied = await write_governor('performance', {
    policies: paths,
    write: async (path) => path.includes('policy1') ? new Error('permission denied') : null,
  })
  assert.equal(denied.message, 'permission denied')
  assert.equal((await write_governor('bad/name', { policies: paths })).message, 'invalid governor: bad/name')
  assert.equal((await write_governor('performance', { policies: [] })).message, 'cpufreq is unavailable')
})
