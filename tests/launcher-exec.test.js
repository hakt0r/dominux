// launcher exec — command → argv, and argv → a spawned child. The spawner is
// injected so the tests never start a process.

import { test, assert } from 'test:runner'
import { argv_for, launch, perform } from '../src/launcher/exec.js'
import { valid_actions, valid_objects } from '../src/launcher/model.js'

const object = (raw) => valid_objects([raw])[0]
const action = (raw) => valid_actions([raw])[0]

const APP = object({
  id: 'app:term',
  type: 'application',
  label: 'Terminal',
  icon: 'utilities-terminal',
  payload: { path: '/usr/share/applications/term.desktop', exec: 'gnome-terminal %i %c %k %f', argv: [], terminal: false },
})

const SHELL_APP = object({
  id: 'app:vim',
  type: 'application',
  label: 'Vim',
  payload: { path: '/usr/share/applications/vim.desktop', exec: 'vim %F', argv: [], terminal: true },
})

const FILE = object({ id: 'file:notes', type: 'file', label: 'notes.txt', payload: { path: '/home/u/notes.txt' } })

const COMMAND = object({ id: 'cmd:htop', type: 'command', label: 'htop', payload: { path: '/usr/bin/htop' } })

const HOST = object({ id: 'host:host1', type: 'host', label: 'host1', payload: {} })

const OPEN = action({ id: 'open', label: 'Open', types: ['application', 'file', 'folder'] })
const OPEN_WITH = action({ id: 'open-with', label: 'Open With', types: ['file'], indirect: 'application' })
const RUN = action({ id: 'run', label: 'Run', types: ['command'] })
const RUN_TERMINAL = action({ id: 'run-in-terminal', label: 'Run in Terminal', types: ['command'] })
const SSH = action({ id: 'ssh', label: 'SSH', types: ['host'], indirect: 'command' })
const REVEAL = action({ id: 'reveal', label: 'Reveal', types: ['file'] })
const WINDOW = action({ id: 'new-window', label: 'New Window', types: ['application'], exec: 'gnome-terminal --window' })

test('an application open expands its field codes and drops the file slot', () => {
  const argv = argv_for({ object: APP, action: OPEN, indirect: null })
  assert.deepEqual(argv, [
    'gnome-terminal',
    '--icon',
    'utilities-terminal',
    'Terminal',
    '/usr/share/applications/term.desktop',
  ])
})

test('Terminal=true wraps the command in the configured terminal', () => {
  const argv = argv_for({ object: SHELL_APP, action: OPEN, indirect: null }, { terminal: ['foot'] })
  assert.deepEqual(argv, ['foot', '-e', 'vim'])
  assert.deepEqual(argv_for({ object: SHELL_APP, action: OPEN, indirect: null }), ['xterm', '-e', 'vim'])
})

test('a desktop action carries its own Exec string', () => {
  assert.deepEqual(argv_for({ object: APP, action: WINDOW, indirect: null }), ['gnome-terminal', '--window'])
})

test('a file opens through xdg-open and reveals through its directory', () => {
  assert.deepEqual(argv_for({ object: FILE, action: OPEN, indirect: null }), ['xdg-open', '/home/u/notes.txt'])
  assert.deepEqual(argv_for({ object: FILE, action: REVEAL, indirect: null }), ['xdg-open', '/home/u'])
})

test('open-with expands the chosen application with the direct file', () => {
  const argv = argv_for({ object: FILE, action: OPEN_WITH, indirect: APP })
  assert.deepEqual(argv, [
    'gnome-terminal',
    '--icon',
    'utilities-terminal',
    'Terminal',
    '/usr/share/applications/term.desktop',
    '/home/u/notes.txt',
  ])
  assert.equal(argv_for({ object: FILE, action: OPEN_WITH, indirect: null }), null)
})

test('commands run directly or in a terminal', () => {
  assert.deepEqual(argv_for({ object: COMMAND, action: RUN, indirect: null }), ['/usr/bin/htop'])
  assert.deepEqual(argv_for({ object: COMMAND, action: RUN_TERMINAL, indirect: null }, { terminal: ['st'] }), [
    'st',
    '-e',
    '/usr/bin/htop',
  ])
})

test('ssh takes the host label and an optional argument', () => {
  assert.deepEqual(argv_for({ object: HOST, action: SSH, indirect: null }), ['ssh', 'host1'])
  assert.deepEqual(argv_for({ object: HOST, action: SSH, indirect: COMMAND }), ['ssh', 'host1', 'htop'])
})

test('an unknown verb or an argument that cannot fill has no argv', () => {
  assert.equal(argv_for({ object: APP, action: action({ id: 'nope', label: 'Nope' }), indirect: null }), null)
  assert.equal(argv_for({ object: object({ id: 'f', type: 'file', label: 'x', payload: {} }), action: OPEN }), null)
})

test('launch spawns once and reports failure as a value', async () => {
  const calls = []
  const ok = await launch(['/bin/true', 'a'], { spawn: (argv) => calls.push(argv) })
  assert.equal(ok, true)
  assert.deepEqual(calls, [['/bin/true', 'a']])

  assert.equal(await launch(['/bin/true'], { spawn: () => { throw new Error('no') } }), false)
  assert.equal(await launch([], { spawn: () => calls.push([]) }), false)
  assert.equal(await launch([''], {}), false)
})

test('perform joins the verb to the spawner', async () => {
  const calls = []
  const launched = await perform(
    { object: COMMAND, action: RUN, indirect: null },
    { spawn: (argv) => calls.push(argv) },
  )
  assert.equal(launched, true)
  assert.deepEqual(calls, [['/usr/bin/htop']])
})

test('a failing perform reports false instead of throwing', async () => {
  const launched = await perform(
    { object: COMMAND, action: action({ id: 'unknown', label: 'Unknown' }), indirect: null },
    { spawn: () => true },
  )
  assert.equal(launched, false)
})
