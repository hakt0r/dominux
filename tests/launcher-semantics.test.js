// launcher semantics — dynamic argument panes, free-text arguments, result
// chaining, text transforms, and live catalog inheritance.

import { assert, test } from 'test:runner'
import { actions_for_objects } from '../src/launcher/actions.js'
import { create_command } from '../src/launcher/command.js'
import { normalize_config } from '../src/launcher/config.js'
import { client_render } from '../src/launcher/document.js'
import { argv_for, perform } from '../src/launcher/exec.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
import { rank_objects } from '../src/launcher/match.js'
import { create_usage } from '../src/launcher/usage.js'
import { window_height } from '../src/launcher/view.js'
import { system_objects } from '../src/launcher/system.js'

const app = create_object({ id: 'app:term', type: 'application', label: 'Terminal', payload: { exec: 'terminal' } })
const host = create_object({ id: 'host:box', type: 'host', label: 'box', payload: {} })
const file = create_object({
  id: 'file:/tmp/notes.txt',
  type: 'file',
  label: 'notes.txt',
  payload: { path: '/tmp/notes.txt' },
})
const ACTIONS = actions_for_objects([app, host, file])

test('the argument pane appears only when the selected action takes an argument', () => {
  const command = create_command({ objects: [app, host, file], actions: ACTIONS })
  assert.equal(command.view().panes[2].open, false, 'Open needs no argument')
  command.key({ type: 'query', text: 'box' })
  assert.equal(command.view().panes[2].open, true, 'SSH shows its argument pane from the start')
  command.key({ type: 'query', text: 'term' })
  assert.equal(command.view().panes[2].open, false, 'Open takes no argument')

  command.key({ type: 'query', text: 'notes' })
  assert.equal(command.view().panes[2].open, false)
  command.key({ type: 'next' })
  assert.equal(command.view().panes[2].open, false)
  command.key({ type: 'step', delta: 1 })
  assert.equal(command.view().panes[2].open, true, 'moving to Open With opens the argument pane')
  command.key({ type: 'step', delta: -1 })
  assert.equal(command.view().panes[2].open, false)
})

test('the document renders only the open panes', () => {
  const command = create_command({ objects: [app], actions: ACTIONS })
  const view = command.view()
  const html = client_render(view)
  assert.equal((html.match(/class="pane/g) ?? []).length, 2)
  assert.ok(html.includes('data-role="object"'))
  assert.ok(html.includes('data-role="action"'))
  assert.ok(!html.includes('data-role="indirect"'))
  assert.ok(html.includes('grid-template-columns:repeat(2,minmax(0,1fr))'))
  const argued = create_command({ objects: [host], actions: ACTIONS })
  const full = client_render(argued.view())
  assert.equal((full.match(/class="pane/g) ?? []).length, 3)
  assert.ok(full.includes('data-role="indirect"'))
  assert.ok(full.includes('grid-template-columns:repeat(3,minmax(0,1fr))'))
})

test('a free-text argument is offered when the action accepts text', () => {
  const command = create_command({ objects: [app, host], actions: ACTIONS })
  command.key({ type: 'query', text: 'box' })
  command.key({ type: 'next' })
  command.key({ type: 'run' })
  assert.equal(command.view().stage, 2)
  command.key({ type: 'query', text: 'ls -la' })
  const rows = command.view().panes[2].rows
  assert.equal(rows[rows.length - 1].label, 'ls -la')
  assert.equal(rows[rows.length - 1].kind, 'text')
  const result = command.key({ type: 'run' })
  assert.equal(result.effect.indirect.type, 'text')
  assert.equal(result.effect.indirect.payload.text, 'ls -la')
})

test('an explicit text indirect works for custom actions and argv templates', () => {
  const actions = valid_actions([
    { id: 'echo', label: 'Echo', types: ['file'], indirect: 'text', command: ['echo', '{arg}'] },
  ])
  const command = create_command({ objects: [file], actions })
  command.key({ type: 'next' })
  command.key({ type: 'run' })
  command.key({ type: 'query', text: 'hello world' })
  const rows = command.view().panes[2].rows
  assert.deepEqual(rows.map((row) => row.kind), ['text'])
  const result = command.key({ type: 'run' })
  assert.deepEqual(argv_for({ object: file, action: actions[0], indirect: result.effect.indirect }), ['echo', 'hello world'])
  const ssh = ACTIONS.find((action) => action.id === 'ssh')
  const argument = create_object({ id: 'text:uname', type: 'text', label: 'uname', payload: { text: 'uname' } })
  assert.deepEqual(argv_for({ object: host, action: ssh, indirect: argument }), ['ssh', 'box', 'uname'])
})

test('SSH accepts a free-text argument and builds the ssh argv', () => {
  const command = create_command({ objects: [host], actions: ACTIONS })
  command.key({ type: 'next' })
  assert.equal(command.view().panes[1].rows[0].label, 'SSH')
  command.key({ type: 'run' })
  assert.equal(command.view().stage, 2)
  command.key({ type: 'query', text: 'uname -a' })
  const rows = command.view().panes[2].rows
  assert.deepEqual(rows.map((row) => row.kind), ['text'])
  const result = command.key({ type: 'run' })
  assert.equal(result.effect.indirect.payload.text, 'uname -a')
  assert.deepEqual(
    argv_for({ object: host, action: ACTIONS.find((action) => action.id === 'ssh'), indirect: result.effect.indirect }),
    ['ssh', 'box', 'uname -a'],
  )
})

test('a fields action followed by a text argument carries both into the run', () => {
  const actions = valid_actions([
    { id: 'echo-note', label: 'Echo Note', types: ['file'], indirect: 'text', fields: [{ name: 'tag', label: 'Tag' }] },
  ])
  const command = create_command({ objects: [file], actions })
  command.key({ type: 'next' })
  const opened = command.key({ type: 'run' })
  assert.equal(opened.effect, null)
  const view = command.view()
  assert.equal(view.stage, 1)
  assert.equal(view.panes[1].form.action, 'echo-note')
  assert.equal(view.panes[2].open, true)
  command.key({ type: 'append', text: 'v1' })
  const stepped = command.key({ type: 'run' })
  assert.equal(stepped.effect, null)
  assert.equal(command.view().stage, 2)
  command.key({ type: 'append', text: 'hello' })
  command.key({ type: 'backspace' })
  assert.equal(command.view().panes[2].query, 'hell')
  command.key({ type: 'append', text: 'o' })
  const result = command.key({ type: 'run' })
  assert.equal(result.effect.indirect.payload.text, 'hello')
  assert.deepEqual(result.effect.fields, { tag: 'v1' })
})

test('backspace retreats from the argument and escape closes the launcher', () => {
  const command = create_command({ objects: [host], actions: ACTIONS })
  command.key({ type: 'next' })
  command.key({ type: 'run' })
  command.key({ type: 'query', text: 'l' })
  command.key({ type: 'backspace' })
  assert.equal(command.view().stage, 2)
  command.key({ type: 'backspace' })
  const view = command.view()
  assert.equal(view.stage, 1)
  assert.equal(view.panes[1].rows[0].label, 'SSH')
  assert.equal(command.key({ type: 'dismiss' }).effect.type, 'close')
})

test('inheriting a new catalog keeps the query, dialog and edits', () => {
  const objects = system_objects(), settings = { config: normalize_config({ maxRows: 11 }), plugins: [] }
  const command = create_command({ objects, actions: ACTIONS, settings })
  command.key({ type: 'query', text: 'settings' })
  command.key({ type: 'run' })
  assert.ok(command.view().dialog !== null)
  assert.equal(command.view().panes[0].query, 'settings')
  const max_index = command.view().dialog.rows.findIndex((row) => row.key === 'maxRows')
  command.key({ type: 'select', index: max_index })
  command.key({ type: 'query', text: '7' })
  assert.equal(command.view().dialog.rows[max_index].value, '7')

  const next = create_command({
    objects,
    actions: ACTIONS,
    settings: { config: normalize_config({ maxRows: 5 }), plugins: [] },
  })
  command.inherit(next.source())
  assert.ok(command.view().dialog !== null, 'the dialog survives a catalog refresh')
  assert.equal(command.view().dialog.rows[max_index].value, '7', 'dialog edits survive a catalog refresh')
  assert.equal(command.view().panes[0].query, 'settings')
  assert.equal(command.source().settings.config.maxRows, 5)
})

test('inheriting keeps a scoped view and an open form', () => {
  const docs = create_object({ id: 'folder:/tmp/docs', type: 'folder', label: 'Docs', payload: { path: '/tmp/docs' } })
  const child = create_object({ id: 'file:/tmp/docs/a.txt', type: 'file', label: 'a.txt', payload: { path: '/tmp/docs/a.txt' } })
  const actions = valid_actions([
    { id: 'open', label: 'Open', types: ['file', 'folder'] },
    { id: 'rename', label: 'Rename', types: ['file'], fields: [{ name: 'name', label: 'New name' }] },
  ])
  const command = create_command({ objects: [docs], actions })
  command.enter_scope({ parent: docs, objects: [child] })
  command.key({ type: 'step', delta: 1 })
  command.key({ type: 'next' })
  command.key({ type: 'query', text: 'rename' })
  command.key({ type: 'run' })
  command.key({ type: 'append', text: 'draft' })
  const next = create_command({ objects: [child], actions })
  command.inherit(next.source())
  const view = command.view()
  assert.equal(view.scope, 1)
  assert.equal(view.stage, 1)
  assert.equal(view.panes[1].form.action, 'rename')
  assert.equal(view.panes[1].form.fields[0].value, 'draft')
  assert.equal(view.panes[0].chosen, 'a.txt')
})

test('text transforms return typed text objects', async () => {
  const text = create_object({ id: 'text:a b', type: 'text', label: 'a b', payload: { text: 'a b' } })
  const actions = valid_actions([
    { id: 'encode-url', label: 'URL Encode', types: ['text'] },
    { id: 'uppercase-text', label: 'Uppercase', types: ['text'] },
    { id: 'lowercase-text', label: 'Lowercase', types: ['text'] },
    { id: 'append-text', label: 'Append', types: ['text'], indirect: 'file' },
  ])
  const encoded = await perform({ object: text, action: actions[0], indirect: null })
  assert.equal(encoded.type, 'text')
  assert.equal(encoded.payload.text, 'a%20b')
  assert.equal(encoded.source, 'transform')
  assert.equal((await perform({ object: encoded, action: actions[1], indirect: null })).payload.text, 'A%20B')
  assert.equal((await perform({ object: text, action: actions[1], indirect: null })).label, 'A B')
  assert.equal((await perform({ object: text, action: actions[2], indirect: null })).label, 'a b')
  const appended = []
  const written = await perform(
    { object: text, action: actions[3], indirect: file },
    {
      appendFile: async (path, data) => {
        appended.push([path, data])
        return true
      },
    },
  )
  assert.deepEqual(appended, [['/tmp/notes.txt', 'a b']])
  assert.equal(written.id, 'file:/tmp/notes.txt')
  const missing = await perform({ object: text, action: actions[3], indirect: null }, { appendFile: async () => true })
  assert.ok(missing instanceof Error)
})

test('duplicate and compress return the transformed object', async () => {
  const actions = valid_actions([
    { id: 'duplicate', label: 'Duplicate', types: ['file'] },
    { id: 'compress', label: 'Compress', types: ['file'] },
  ])
  const calls = []
  const io = {
    stat: async (path) => (path === '/tmp/notes.txt' ? { is_file: true, is_dir: false, size: 2 } : null),
    readFile: async () => Uint8Array.from([1]),
    writeFile: async (path) => {
      calls.push(['write', path])
      return true
    },
    rename: async () => true,
    remove: async () => true,
    mkdir: async () => true,
    readDir: async () => [],
  }
  const duplicated = await perform({ object: file, action: actions[0], indirect: null }, { io })
  assert.equal(duplicated.payload.path, '/tmp/notes.txt copy')
  assert.deepEqual(calls, [['write', '/tmp/notes.txt copy']])
  const spawned = []
  const compressed = await perform(
    { object: file, action: actions[1], indirect: null },
    { spawn: (argv) => spawned.push(argv) },
  )
  assert.equal(compressed.payload.path, '/tmp/notes.txt.tar.zst')
  assert.equal(spawned[0][0], 'tar')
})

test('a learned detail match does not outrank a label prefix', () => {
  const objects = valid_objects([
    { id: 'folder:/root/Documents', type: 'folder', label: 'Documents', detail: '/root/Documents' },
    { id: 'file:alpha', type: 'file', label: 'alpha.txt', detail: '/root/Documents/alpha.txt' },
  ])
  const usage = create_usage({ entries: { 'object:file:alpha': { count: 20, at: 0 } }, clock: () => 0 })
  assert.deepEqual(
    rank_objects('Documents', objects, { usage, now: 0 }).map((entry) => entry.id),
    ['folder:/root/Documents', 'file:alpha'],
  )
})

test('the resident window height is reserved for the configured row count', () => {
  assert.equal(window_height(9, 1000), 24 + 44 + 58 + 34 + 9 * 46)
  assert.equal(window_height(3, 1000), 24 + 44 + 58 + 34 + 3 * 46)
  assert.equal(window_height(40, 1000), 600)
  assert.equal(window_height(0, 1000), 24 + 44 + 58 + 34 + 9 * 46)
})
