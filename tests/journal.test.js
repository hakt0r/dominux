// journal — line classification, service transitions, the journal replay and
// the dmesg/kmsg kernel fallback. No journalctl, dmesg, kmsg or console in the
// test process: every source is injected.

import { assert, test } from 'test:runner'
import { classify, count_states, create_journal, parse_kmsg, service_line, unit_list } from '../src/backend/journal.js'

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const fake_command = ({ output = { success: true, stdout: '' }, lines = [] } = {}) => {
  const calls = []
  const spawned = []
  const make = (nameOrArgs = [], maybeArgs = []) => {
    const args = Array.isArray(nameOrArgs) ? nameOrArgs : maybeArgs
    calls.push(args)
    return {
      output: () => Promise.resolve(output),
      spawn: () => {
        const child = {
          pid: spawned.length + 1,
          signal: null,
          stdout: {
            lines: async function* lines_of() {
              for (const line of lines) yield line
            },
          },
          kill(signal) {
            child.signal = signal
            return 0
          },
        }
        spawned.push(child)
        return child
      },
    }
  }
  return { make, calls, spawned }
}

const harness = (options = {}) => {
  const pushed = []
  const command = options.command ?? fake_command()
  const dmesg = options.dmesg ?? fake_command()
  const journal = create_journal({
    push: (line) => pushed.push(line),
    units: options.units ?? (() => ({ units: [] })),
    available: options.available ?? (() => true),
    command: command.make,
    kmsg_command: options.kmsg_command ?? command.make,
    dmesg_command: dmesg.make,
    kmsg_stat: options.kmsg_stat ?? (() => Promise.reject(new Error('no kmsg'))),
    console_source: options.console_source ?? (() => ({ poll: () => Promise.resolve(null) })),
    now: () => 0,
    poll_ms: 0,
    ...options.extra,
  })
  return { journal, pushed, command, dmesg }
}

await test('lines are classified by the verb systemd actually wrote', () => {
  assert.equal(classify('Started sshd.service'), 'started')
  assert.equal(classify('Starting Network Manager...'), 'starting')
  assert.equal(classify('Failed cups.service'), 'failed')
  assert.equal(classify('Job for cups.service failed because the control process exited'), 'failed')
  assert.equal(classify('[    0.000000] Linux version 6.1'), 'kernel')
  assert.equal(classify('Linux version 6.1'), 'kernel')
  assert.equal(classify('Reached target Multi-User System'), 'plain')
})

await test('a unit state becomes the line systemd would have logged', () => {
  assert.equal(service_line('sshd.service', 'active'), 'Started sshd.service')
  assert.equal(service_line('sshd.service', 'activating'), 'Starting sshd.service')
  assert.equal(service_line('sshd.service', 'reloading'), 'Starting sshd.service')
  assert.equal(service_line('sshd.service', 'failed'), 'Failed sshd.service')
  assert.equal(service_line('sshd.service', 'inactive'), null)
  assert.equal(service_line('', 'active'), null)
})

await test('unit counts only count active and activating states', () => {
  const reply = {
    units: [
      { name: 'a.service', active: 'active' },
      { name: 'b.service', active: 'activating' },
      { name: 'c.service', active: 'failed' },
      { name: 'd.service', active: 'inactive' },
    ],
  }
  assert.deepEqual(count_states(reply), { units: reply.units, active: 1, activating: 1 })
  assert.deepEqual(unit_list(reply.units), reply.units)
  assert.deepEqual(unit_list(null), [])
})

await test('a kernel record keeps its timestamp and message', () => {
  assert.equal(parse_kmsg('6,123,456789,-;usb 1-1: new device'), '[    0.456789] usb 1-1: new device')
  assert.equal(parse_kmsg('plain line'), 'plain line')
})

await test('the current boot is replayed, then followed live, then stopped', async () => {
  const command = fake_command({
    output: { success: true, stdout: 'Linux version 6.1\nStarted foo.service\n' },
    lines: ['Reached target Multi-User System'],
  })
  const { journal, pushed } = harness({ command })
  assert.equal(await journal.start(), 'journal', 'journalctl is the source')
  assert.deepEqual(command.calls[0], ['-b', '-o', 'cat', '-n', '250'], 'the backfill command')
  await settle()
  assert.deepEqual(command.calls[1], ['-b', '-o', 'cat', '-f'], 'the follow command')
  assert.deepEqual(pushed, [
    'Linux version 6.1',
    'Started foo.service',
    'Reached target Multi-User System',
  ])
  assert.equal(journal.stop(), true)
  await settle()
  assert.equal(command.spawned[0].signal, 'SIGTERM')
  assert.equal(journal.running, false)
})

await test('a non-zero journalctl backfills the kernel log with dmesg, then follows kmsg', async () => {
  const command = fake_command({ output: { success: false, stdout: '' }, lines: ['live kernel line'] })
  const dmesg = fake_command({
    output: { success: true, stdout: '[    0.100000] first kernel line\n[    0.200000] second kernel line\n' },
  })
  const { journal, pushed } = harness({ command, dmesg, available: () => true })
  assert.equal(await journal.start(), 'kmsg')
  await settle()
  assert.deepEqual(pushed, [
    '[    0.100000] first kernel line',
    '[    0.200000] second kernel line',
    'live kernel line',
  ])
  journal.stop()
})

await test('busybox dmesg is tried before the host dmesg', async () => {
  const calls = []
  const dmesg_command = (name, args) => {
    calls.push([name, ...args])
    return {
      output: () =>
        Promise.resolve(
          name === 'busybox'
            ? { success: false, stdout: '' }
            : { success: true, stdout: '[    0.500000] kernel from dmesg\n' },
        ),
    }
  }
  const { journal, pushed } = harness({ available: () => false, extra: { dmesg_command } })
  assert.equal(await journal.start(), 'kmsg')
  await settle()
  assert.deepEqual(calls, [['busybox', 'dmesg'], ['dmesg']])
  assert.deepEqual(pushed, ['[    0.500000] kernel from dmesg'])
  journal.stop()
})

await test('an empty dmesg still follows a readable /dev/kmsg', async () => {
  const dmesg = fake_command({ output: { success: false, stdout: '' } })
  const { journal } = harness({ available: () => false, dmesg, kmsg_stat: () => Promise.resolve({}) })
  assert.equal(await journal.start(), 'kmsg')
  journal.stop()
})

await test('without journald, dmesg or kmsg the console is the source', async () => {
  const source = { poll: () => Promise.resolve(['console boot line']) }
  const { journal, pushed } = harness({
    available: () => false,
    console_source: () => source,
  })
  assert.equal(await journal.start(), 'console')
  journal.tick(0)
  await settle()
  assert.deepEqual(pushed, ['console boot line'])
  journal.stop()
})

await test('only observed unit transitions become lines', async () => {
  let reply = { units: [{ name: 'a.service', active: 'activating' }] }
  const { journal, pushed } = harness({
    command: fake_command(),
    units: () => reply,
  })
  await journal.start()
  await settle()
  journal.tick(0)
  await settle()
  assert.deepEqual(pushed, [], 'the first snapshot seeds, it does not log')
  reply = { units: [{ name: 'a.service', active: 'active' }] }
  journal.tick(1)
  await settle()
  assert.deepEqual(pushed, ['Started a.service'])
  reply = { units: [{ name: 'a.service', active: 'active' }] }
  journal.tick(2)
  await settle()
  assert.deepEqual(pushed, ['Started a.service'], 'an unchanged unit is silent')
  reply = { units: [{ name: 'a.service', active: 'failed' }] }
  journal.tick(3)
  await settle()
  assert.deepEqual(pushed, ['Started a.service', 'Failed a.service'])
  journal.stop()
})

await test('a failed journal follow falls back to the console without leaking', async () => {
  const command = {
    calls: [],
    make: (args = []) => {
      command.calls.push(args)
      return {
        output: () => Promise.resolve({ success: true, stdout: 'backfilled line\n' }),
        spawn: () => {
          throw new Error('spawn refused')
        },
      }
    },
  }
  const source = { poll: () => Promise.resolve(null) }
  const { journal, pushed } = harness({ command, console_source: () => source })
  assert.equal(await journal.start(), 'journal')
  await settle()
  assert.equal(journal.source, 'console')
  assert.deepEqual(pushed, ['backfilled line'])
  journal.stop()
})
