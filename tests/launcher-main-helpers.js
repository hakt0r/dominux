import { assert, test } from 'test:runner'
import { create_command } from '../src/launcher/command.js'
import { config_path, normalize_config, sample_config, usage_path } from '../src/launcher/config.js'
import { KEYVAL } from '../src/launcher/keys.js'
import { load_catalog } from '../src/launcher/load.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
import { parse, request_reindex, resolve_browse, run_surface, run_ui, view_height } from '../src/launcher/main.js'

export const env_of = (table) => (key) => table[key]

export const objects = (ids) => valid_objects(ids.map((id) => ({ id, label: id })))

export const pane = (overrides) => ({ role: 'object', open: true, active: false, rows: [], ...overrides })

export const app = valid_objects([
  { id: 'app:term', type: 'application', label: 'Terminal', payload: { exec: 'terminal' } },
  { id: 'app:files', type: 'application', label: 'Files', payload: { exec: 'files' } },
])
export const verbs = valid_actions([{ id: 'open', label: 'Open', types: ['application'] }])

export const fake_popup = (messages) => {
  const queue = [...messages]
  const seen = { documents: [], scripts: [], moves: [], grabs: [], closed: 0, opened: null, eval_ok: true }
  const handle = {
    async eval(script) {
      seen.scripts.push(script)
      return seen.eval_ok
    },
    async update(document) {
      seen.documents.push(document)
      return true
    },
    async move(rect) {
      seen.moves.push(rect)
      return true
    },
    async poll() {
      return queue.shift() ?? null
    },
    async alive() {
      return true
    },
    async grab(enable) {
      seen.grabs.push(enable)
      return true
    },
    async close() {
      seen.closed += 1
      return true
    },
  }
  const popup = {
    async open(options) {
      seen.opened = options
      seen.documents.push(options.document)
      return handle
    },
  }
  return { popup, seen, queue }
}

export const ui = (messages, overrides = {}) => {
  const { objects = app, ...rest } = overrides
  const command = create_command({ objects, actions: verbs })
  const fake = fake_popup(messages)
  const performed = []
  let saved = 0
  const run = run_ui({
    command,
    config: { terminal: ['xterm'] },
    popup: fake.popup,
    perform: async (effect) => performed.push(effect),
    save: async () => {
      saved += 1
    },
    sleep: async () => {},
    ...rest,
  })
  return { run, fake, performed, save_count: () => saved, command }
}

export const key = (keyval, state = 0, text = '') => ({ type: 'key', keyval, state, text })

export const fake_surface = (messages) => {
  const queue = [...messages]
  const frames = []
  return {
    frames,
    surface: {
      async present(frame) {
        frames.push(frame)
        return true
      },
      async pump() {
        return queue.splice(0, queue.length)
      },
      async close() {
        return true
      },
    },
  }
}

export const paint_frames = () => {
  const views = []
  return { views, painter: { paint: (view) => (views.push(view), 'frame') } }
}

export const folder = create_object({
  id: 'folder:/tmp/docs',
  type: 'folder',
  label: 'Docs',
  payload: { path: '/tmp/docs' },
})

export const fake_read = async () => [
  { name: 'a.txt', path: '/tmp/docs/a.txt', kind: 'file' },
  { name: 'sub', path: '/tmp/docs/sub', kind: 'dir' },
  { name: '.hidden', path: '/tmp/docs/.hidden', kind: 'file' },
]
