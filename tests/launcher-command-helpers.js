import { assert, test } from 'test:runner'
import { create_command } from '../src/launcher/command.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
import { create_usage } from '../src/launcher/usage.js'

export const OBJECTS = valid_objects([
  { id: 'term', type: 'application', label: 'Terminal', keywords: ['shell'] },
  { id: 'files', type: 'application', label: 'Files' },
  { id: 'code', type: 'application', label: 'Code' },
  { id: 'host1', type: 'host', label: 'host1' },
  { id: 'ls', type: 'command', label: 'ls' },
  { id: 'notes', type: 'file', label: 'notes.txt', payload: { path: '/home/u/notes.txt' } },
])

export const ACTIONS = valid_actions([
  { id: 'open', label: 'Open', types: ['application', 'file', 'folder'] },
  { id: 'open-with', label: 'Open With', types: ['application', 'file'], indirect: 'application' },
  { id: 'ssh', label: 'SSH', types: ['host'], indirect: 'command' },
  { id: 'run', label: 'Run', types: ['command'] },
])

export const harness = (options = {}) => create_command({ objects: OBJECTS, actions: ACTIONS, ...options })

export const DOCS = create_object({
  id: 'folder:/tmp/docs',
  type: 'folder',
  label: 'Docs',
  payload: { path: '/tmp/docs' },
})

export const labels = (pane) => pane.rows.map((row) => row.label)
