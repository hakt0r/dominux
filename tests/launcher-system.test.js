// launcher system actions — the built-in objects and the command sentence.

import { assert, test } from 'test:runner'
import { actions_for_objects } from '../src/launcher/actions.js'
import { create_command } from '../src/launcher/command.js'
import { normalize_config } from '../src/launcher/config.js'
import { valid_actions } from '../src/launcher/model.js'
import { actions_for } from '../src/launcher/results.js'
import { scan_system, system_objects } from '../src/launcher/system.js'
import { create_usage } from '../src/launcher/usage.js'

const settings = () => ({
  config: normalize_config({ maxRows: 11 }),
  plugins: [],
})
const harness = () => {
  const objects = system_objects(),
    actions = actions_for_objects(objects),
    command = create_command({ objects, actions, settings: settings(), usage: create_usage({ clock: () => 5 }) })
  return { objects, actions, command }
}

test('system objects are typed actions with a command payload and a default invoke verb', async () => {
  const objects = await scan_system()
  assert.deepEqual(objects.map((object) => object.payload.command), ['settings', 'reindex', 'reload', 'usage-reset', 'quit'])
  assert.ok(objects.every((object) => object.type === 'action' && object.source === 'system'))
  const actions = actions_for_objects(objects)
  assert.ok(actions.some((action) => action.id === 'invoke'))
  assert.deepEqual(actions_for(objects[0], '', actions).map((action) => action.id), ['invoke'])
  assert.equal(objects[0].label, 'Launcher Settings')
  assert.ok(objects[1].keywords.includes('refresh'))
})

test('running Launcher Settings opens the dialog in place and bumps usage', () => {
  const { command } = harness()
  command.key({ type: 'query', text: 'settings' })
  const outcome = command.key({ type: 'run' })
  assert.equal(outcome.changed, true)
  assert.equal(outcome.effect, null)
  const view = command.view()
  assert.equal(view.dialog.title, 'Launcher settings')
  assert.ok(view.dialog.rows.some((row) => row.key === 'sources.desktop'))
  assert.ok(view.dialog.rows.some((row) => row.key === 'maxRows' && row.value === '11'))
})

test('a control object emits a control effect instead of spawning a program', () => {
  const { command } = harness()
  command.key({ type: 'query', text: 'rebuild' })
  const outcome = command.key({ type: 'run' })
  assert.equal(outcome.effect.type, 'control')
  assert.equal(outcome.effect.command, 'reindex')
  assert.equal(outcome.effect.object.id, 'launcher:reindex')
  command.reset()
  command.key({ type: 'query', text: 'quit' })
  assert.equal(command.key({ type: 'run' }).effect.command, 'quit')
})

test('the dialog keys take over the sentence until escape or save', () => {
  const { command } = harness()
  command.key({ type: 'query', text: 'settings' })
  command.key({ type: 'run' })
  assert.equal(command.key({ type: 'next' }).changed, true)
  assert.equal(command.view().dialog.index, 1)
  const cancelled = command.key({ type: 'dismiss' })
  assert.equal(cancelled.effect, null)
  assert.equal(command.view().dialog, null)
  assert.equal(command.view().panes[0].query, 'settings')
})

test('saving the dialog emits a settings effect carrying the new config', () => {
  const { command } = harness()
  command.key({ type: 'query', text: 'settings' })
  command.key({ type: 'run' })
  const dialog = command.view().dialog
  const save_index = dialog.rows.findIndex((row) => row.key === '__save')
  command.key({ type: 'select', index: save_index })
  const saved = command.key({ type: 'run' })
  assert.equal(saved.effect.type, 'settings')
  assert.equal(saved.effect.config.maxRows, 11)
  assert.equal(command.view().dialog, null)
})

test('system commands still bump the learned ranking', () => {
  const usage = create_usage({ clock: () => 5 })
  const objects = system_objects(), actions = actions_for_objects(objects)
  const command = create_command({ objects, actions, usage, settings: settings() })
  command.key({ type: 'query', text: 'rebuild' })
  command.key({ type: 'run' })
  assert.equal(usage.get('object:launcher:reindex').count, 1)
  assert.equal(usage.get('action:invoke').count, 1)
  assert.equal(usage.get('command:launcher:reindex|invoke|').count, 1)
})

test('without a settings snapshot the settings command falls back to a control effect', () => {
  const objects = system_objects(), actions = actions_for_objects(objects)
  const command = create_command({ objects, actions: valid_actions([...actions]) })
  command.key({ type: 'query', text: 'settings' })
  const outcome = command.key({ type: 'run' })
  assert.equal(outcome.effect.type, 'control')
  assert.equal(outcome.effect.command, 'settings')
})
