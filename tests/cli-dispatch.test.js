// cli dispatch — every command in the table still resolves to its module.
import { assert, test } from 'test:runner'
import { COMMANDS, load } from '../tools/cli/dispatch.js'
import { main } from '../tools/cli/main.js'
import { VERSION, wants_version } from '../tools/cli/version.js'

const EXPECTED = [
  'audio',
  'bar',
  'bundle',
  'display',
  'dm',
  'doctor',
  'greeter',
  'help',
  'inspect',
  'install',
  'launcher',
  'mesh',
  'overlay',
  'seat',
  'service',
  'session',
  'subsystem',
  'ui',
  'update',
  'verify',
  'version',
]

await test('the command table lists every user-facing verb', () => {
  assert.deepEqual(Object.keys(COMMANDS).sort(), EXPECTED)
})

await test('every lazy loader resolves to a runnable command module', async () => {
  for (const [verb, loader] of Object.entries(COMMANDS)) {
    if (loader === null) continue
    assert.equal(typeof loader, 'function', verb)
    const module = await loader()
    assert.equal(typeof module, 'object', verb)
    assert.ok(module !== null && !(module instanceof Error), verb)
    assert.ok(typeof module.run === 'function' || typeof module.verify === 'function', verb)
  }
})

await test('load rejects unknown commands without throwing', async () => {
  assert.equal(await load('nope'), null)
  assert.equal(await load('version'), null)
})

await test('version is recognised as a verb and as a global flag', () => {
  assert.equal(wants_version('version', {}), true)
  assert.equal(wants_version(undefined, { version: true }), true)
  assert.equal(wants_version('launcher', {}), false)
})

await test('the entry prints the version before the command table loads', async () => {
  const lines = [], log = console.log
  console.log = (line) => lines.push(line)
  try {
    assert.equal(await main(['version']), 0)
    assert.equal(await main(['--version']), 0)
  } finally {
    console.log = log
  }
  assert.deepEqual(lines, [VERSION, VERSION])
})
