// launcher dialog — the settings modal model: rows, toggles, editing, save.

import { assert, test } from 'test:runner'
import { normalize_config } from '../src/launcher/config.js'
import { create_settings_dialog, dialog_config, dialog_key, dialog_view } from '../src/launcher/dialog.js'

const PLUGIN = Object.freeze({
  id: 'notes',
  label: 'Notes',
  path: '/p/notes.js',
  sources: Object.freeze([{ id: 'plugin:notes:journal', label: 'Journal', scan: async () => [] }]),
  actions: Object.freeze([]),
})
const CONFIG = normalize_config(
  {
    sources: { desktop: true, path: false },
    terminal: ['foot', '-e'],
    desktopEnv: ['dominux'],
    maxRows: 12,
    files: { depth: 2, limit: 500 },
    mediaDirs: ['/m'],
    plugins: { dirs: ['~/p'], disabled: [] },
    actions: [{ id: 'go', label: 'Go', types: ['file'], command: ['echo'] }],
  },
  { pluginSources: ['plugin:notes:journal'] },
)
const dialog = () => create_settings_dialog({ config: CONFIG, plugins: [PLUGIN] })
const index_of = (state, key) => state.rows.findIndex((row) => row.key === key)
const select = (state, key) => dialog_key(state, { type: 'select', index: index_of(state, key) }).state

test('the dialog exposes sources, general, files, plugins and the two actions', () => {
  const state = dialog()
  const keys = state.rows.map((row) => row.key)
  assert.ok(keys.includes('sources.desktop'))
  assert.ok(keys.includes('sources.system'))
  assert.ok(keys.includes('sources.plugin:notes:journal'))
  assert.ok(keys.includes('maxRows'))
  assert.ok(keys.includes('files.depth'))
  assert.ok(keys.includes('plugins.disabled:notes'))
  assert.deepEqual(keys.slice(-2), ['__save', '__cancel'])
  const plugin_source = state.rows[index_of(state, 'sources.plugin:notes:journal')]
  assert.equal(plugin_source.label, 'Journal (Notes)')
  assert.equal(plugin_source.detail, 'plugin source')
  const view = dialog_view(state)
  assert.equal(view.title, 'Launcher settings')
  assert.equal(view.index, 0)
  assert.equal(view.total, state.rows.length)
  assert.equal(view.rows[0].active, true)
  assert.deepEqual(dialog_view(null), null)
})

test('a stale plugin source toggle is never shown in the dialog rows', () => {
  const stale = normalize_config(
    { sources: { 'plugin:gone:old': false, 'plugin:notes:journal': true } },
    { pluginSources: ['plugin:notes:journal'] },
  )
  const state = create_settings_dialog({ config: stale, plugins: [PLUGIN] })
  const keys = state.rows.map((row) => row.key)
  assert.ok(keys.includes('sources.plugin:notes:journal'))
  assert.ok(!keys.includes('sources.plugin:gone:old'))
})

test('a disabled plugin keeps a toggle row so a second save preserves it', () => {
  const disabled = normalize_config(
    { sources: { desktop: false }, plugins: { disabled: ['notes'] } },
    { pluginSources: [] },
  )
  const state = create_settings_dialog({ config: disabled, plugins: [] })
  const entry = state.rows.find((row) => row.key === 'plugins.disabled:notes')
  assert.ok(entry !== undefined)
  assert.equal(entry.label, 'notes')
  assert.equal(entry.detail, 'plugin · disabled')
  assert.equal(entry.value, false)
  assert.deepEqual(dialog_config(state).plugins.disabled, ['notes'])
  const enabled = dialog_key(select(state, 'plugins.disabled:notes'), { type: 'run' }).state
  assert.deepEqual(dialog_config(enabled).plugins.disabled, [])
})

test('enter flips a toggle and space only toggles toggle rows', () => {
  const state = select(dialog(), 'sources.path')
  assert.equal(state.rows[state.index].value, false)
  const flipped = dialog_key(state, { type: 'run' })
  assert.equal(flipped.changed, true)
  assert.equal(flipped.effect, null)
  assert.equal(flipped.state.rows[flipped.state.index].value, true)
  const spaced = dialog_key(flipped.state, { type: 'append', text: ' ' })
  assert.equal(spaced.state.rows[spaced.state.index].value, false)
  const text_state = select(dialog(), 'maxRows')
  const appended = dialog_key(text_state, { type: 'append', text: ' ' })
  assert.equal(appended.changed, false)
  assert.equal(appended.state.rows[appended.state.index].value, '12')
})

test('typing edits text and number rows and backspace trims them', () => {
  const state = select(dialog(), 'maxRows')
  const typed = dialog_key(state, { type: 'query', text: '7' })
  assert.equal(typed.state.rows[typed.state.index].value, '7')
  const appended = dialog_key(typed.state, { type: 'append', text: '0' })
  assert.equal(appended.state.rows[appended.state.index].value, '70')
  const trimmed = dialog_key(appended.state, { type: 'backspace' })
  assert.equal(trimmed.state.rows[trimmed.state.index].value, '7')
  const terminal = select(dialog(), 'terminal')
  const edited = dialog_key(terminal, { type: 'query', text: 'kitty' })
  assert.equal(dialog_config(edited.state).terminal.join(' '), 'kitty')
})

test('tab and arrows move the selection and clamp at both ends', () => {
  const state = dialog()
  const moved = dialog_key(state, { type: 'next' }).state
  assert.equal(moved.index, 1)
  assert.equal(dialog_key(moved, { type: 'prev' }).state.index, 0)
  assert.equal(dialog_key(moved, { type: 'prev' }).state.index, 0)
  const last = dialog_key(state, { type: 'select', index: 999 }).state
  assert.equal(last.index, state.rows.length - 1)
  assert.equal(dialog_key(last, { type: 'next' }).changed, false)
})

test('saving writes the edited values back through the config normalizer', () => {
  let state = select(dialog(), 'sources.path')
  state = dialog_key(state, { type: 'run' }).state
  state = select(state, 'maxRows')
  state = dialog_key(state, { type: 'query', text: '999' }).state
  state = select(state, 'mediaDirs')
  state = dialog_key(state, { type: 'query', text: '/a, /b' }).state
  state = select(state, 'plugins.dirs')
  state = dialog_key(state, { type: 'query', text: '~/extra' }).state
  state = select(state, 'plugins.disabled:notes')
  state = dialog_key(state, { type: 'run' }).state
  state = select(state, '__save')
  const saved = dialog_key(state, { type: 'run' })
  assert.equal(saved.state, null)
  assert.equal(saved.effect.type, 'settings')
  const config = saved.effect.config
  assert.equal(config.sources.path, true)
  assert.equal(config.maxRows, 40)
  assert.deepEqual(config.mediaDirs, ['/a', '/b'])
  assert.deepEqual(config.plugins.dirs, ['~/extra'])
  assert.deepEqual(config.plugins.disabled, ['notes'])
  assert.equal(config.desktopEnv.join(','), 'dominux')
  assert.deepEqual(config.actions.map((action) => action.id), ['go'])
  assert.equal(config.usagePath, CONFIG.usagePath)
})

test('escape and cancel close without an effect', () => {
  const state = dialog()
  const escaped = dialog_key(state, { type: 'dismiss' })
  assert.equal(escaped.state, null)
  assert.equal(escaped.effect, null)
  assert.equal(escaped.changed, true)
  const cancelled = dialog_key(select(state, '__cancel'), { type: 'run' })
  assert.equal(cancelled.state, null)
  assert.equal(cancelled.effect, null)
  assert.equal(dialog_key(null, { type: 'run' }).changed, false)
})
