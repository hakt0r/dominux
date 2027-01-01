// launcher fast — the toggle path answers from the control channel alone,
// without loading the UI, catalog or painting modules.
import { assert, test } from 'test:runner'
import { try_fast } from '../src/launcher/fast.js'
import { USAGE } from '../src/launcher/cli.js'
import { sample_config } from '../src/launcher/config.js'
import { run } from '../tools/cli/launcher.js'

const capture = () => {
  const lines = []
  return { lines, output: (line) => lines.push(line) }
}

await test('a plain invocation sends toggle to the control path and finishes', async () => {
  const sent = []
  const outcome = await try_fast([], {
    send: async (path, command) => {
      sent.push([path, command])
      return true
    },
    control: () => '/run/user/1/dominux/launcher-X1',
    output: () => {},
  })
  assert.equal(outcome, 0)
  assert.deepEqual(sent, [['/run/user/1/dominux/launcher-X1', 'toggle']])
})

await test('with no resident daemon the plain invocation falls through', async () => {
  const sent = []
  const outcome = await try_fast([], {
    send: async (path, command) => {
      sent.push([path, command])
      return false
    },
    control: () => '/run/user/1/dominux/launcher-X1',
    output: () => {},
  })
  assert.equal(outcome, null)
  assert.deepEqual(sent, [['/run/user/1/dominux/launcher-X1', 'toggle']])
})

await test('help and dump-config print from the fast path without touching control', async () => {
  const sent = []
  const send = async (...args) => {
    sent.push(args)
    return true
  }
  const help = capture()
  assert.equal(await try_fast(['--help'], { send, output: help.output }), 0)
  assert.equal(help.lines[0], USAGE)
  const dump = capture()
  assert.equal(await try_fast(['--dump-config'], { send, output: dump.output }), 0)
  assert.equal(dump.lines[0], sample_config().trimEnd())
  assert.deepEqual(sent, [])
})

await test('--settings sends the settings verb to the resident launcher', async () => {
  const sent = []
  const outcome = await try_fast(['--settings'], {
    send: async (path, command) => {
      sent.push([path, command])
      return true
    },
    control: () => '/run/user/1/dominux/launcher-X1',
    output: () => {},
  })
  assert.equal(outcome, 0)
  assert.deepEqual(sent, [['/run/user/1/dominux/launcher-X1', 'settings']])
})

await test('non-toggle modes never send a toggle', async () => {
  const sent = []
  const send = async (...args) => {
    sent.push(args)
    return true
  }
  for (const forwarded of [['--print', 'term'], ['--json'], ['--html'], ['--webkit'], ['--daemon'], ['--reindex']]) {
    assert.equal(await try_fast(forwarded, { send, output: () => {} }), null)
  }
  assert.deepEqual(sent, [])
})

await test('the CLI wrapper returns the fast outcome and skips the heavy module', async () => {
  let full = 0
  const fast = {
    send: async () => true,
    control: () => '/c',
    output: () => {},
  }
  const full_runner = async () => {
    full += 1
    return 9
  }
  assert.equal(await run([], {}, { fast, full: full_runner }), 0)
  assert.equal(full, 0)
})

await test('the CLI wrapper falls back to the full launcher when fast path declines', async () => {
  const fast = { send: async () => false, control: () => '/c', output: () => {} }
  const seen = []
  const full = async (forwarded) => {
    seen.push(forwarded)
    return 7
  }
  assert.equal(await run(['--print', 'x'], {}, { fast, full }), 7)
  assert.deepEqual(seen, [['--print', 'x']])
})

await test('the explicit toggle verb sends toggle without loading the full launcher', async () => {
  const sent = []
  const fast = {
    send: async (path, command) => {
      sent.push([path, command])
      return true
    },
    control: () => '/c',
    output: () => {},
  }
  let full = 0
  const full_runner = async () => {
    full += 1
    return 9
  }
  assert.equal(await run(['toggle'], {}, { fast, full: full_runner }), 0)
  assert.equal(full, 0)
  assert.deepEqual(sent, [['/c', 'toggle']])
})

await test('an unknown positional falls through to the full launcher untouched', async () => {
  const sent = []
  const fast = {
    send: async (...args) => {
      sent.push(args)
      return true
    },
    control: () => '/c',
    output: () => {},
  }
  const seen = []
  const full = async (forwarded) => {
    seen.push(forwarded)
    return 3
  }
  assert.equal(await run(['nope'], {}, { fast, full }), 3)
  assert.deepEqual(seen, [['nope']])
  assert.deepEqual(sent, [])
})
