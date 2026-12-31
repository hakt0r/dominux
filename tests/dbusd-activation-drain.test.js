import { assert, test } from 'test:runner'
import { create_activator } from '../src/dbusd/activator.js'
import { entry_for, fake_child, registry_of, sleep } from './dbusd-services-helpers.js'

const counting_stream = (counter, key) => ({
  async *lines() {
    counter[key] += 1
    yield 'ready'
    counter[key] += 1
  },
})

await test('exec activation drains the child stdout and stderr pipes', async () => {
  const pulls = { stdout: 0, stderr: 0 }
  const activator = create_activator({
    runtime: '/run/dominux/s1',
    socket_path: '/run/dominux/s1/bus',
    registry: registry_of([entry_for()]),
    spawn: async () => ({
      ...fake_child(),
      stdout: counting_stream(pulls, 'stdout'),
      stderr: counting_stream(pulls, 'stderr'),
    }),
    wait_for_name: async () => true,
    has_owner: () => false,
    allow_exec: true,
  })
  const result = await activator.start('org.example.Auto')
  assert.equal(result.ok, true)
  await sleep(10)
  assert.equal(pulls.stdout, 2)
  assert.equal(pulls.stderr, 2)
})

await test('an external SystemdService unit goes straight to exec activation', async () => {
  let supervisor_calls = 0
  const logs = []
  let spawned = 0
  const activator = create_activator({
    runtime: '/run/dominux/s1',
    socket_path: '/run/dominux/s1/bus',
    registry: registry_of([entry_for({ systemdService: 'xdg-desktop-portal.service' })]),
    backend: 'auto',
    connect_control: async () => {
      supervisor_calls += 1
      return { start: async () => ({ active: 'active' }), close: async () => {} }
    },
    spawn: async () => {
      spawned += 1
      return fake_child()
    },
    wait_for_name: async () => true,
    has_owner: () => false,
    allow_exec: true,
    log: (message) => logs.push(message),
  })
  const result = await activator.start('org.example.Auto')
  assert.equal(result.ok, true)
  assert.equal(supervisor_calls, 0)
  assert.equal(spawned, 1)
  assert.deepEqual(logs, [])
})
