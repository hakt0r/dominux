// audio state — persisted defaults/volumes normalisation and injectable io.

import { test, assert } from 'test:runner'
import {
  STATE_VERSION,
  empty_state,
  load_state,
  normalize_state,
  parse_state,
  save_state,
  serialize_state,
  state_path,
  validate_state,
} from '../src/audio/state.js'

const has_error = (result, needle) =>
  result.ok === false && result.errors.some((error) => error.includes(needle))

const VOLUME = { channels: 2, values: [0x10000, 0x10000] }

const FULL_STATE = {
  default_sink: 'speaker',
  default_source: 'mic',
  sinks: { speaker: { volume: VOLUME, mute: false } },
  sources: { mic: { volume: { channels: 1, values: [0x8000] }, mute: true } },
  streams: { firefox: { volume: [0x10000, 0x8000], mute: false } },
}

test('empty_state and normalize_state provide stable defaults', () => {
  assert.deepEqual(empty_state(), {
    version: STATE_VERSION,
    default_sink: '',
    default_source: '',
    sinks: {},
    sources: {},
    streams: {},
    devices: {},
  })
  assert.deepEqual(normalize_state({}), empty_state())
  assert.deepEqual(normalize_state('bad'), empty_state())
  const normalized = normalize_state({
    sinks: { speaker: { volume: [0x10000, 0x8000], mute: true } },
    streams: { app: { volume: { channels: 1, values: [0x2000] } } },
  })
  assert.deepEqual(normalized.sinks.speaker, {
    volume: { channels: 2, values: [0x10000, 0x8000] },
    mute: true,
  })
  assert.deepEqual(normalized.streams.app, {
    volume: { channels: 1, values: [0x2000] },
    mute: false,
  })
  assert.deepEqual(normalized.sources, {})
})

test('validate_state accepts defaults and normalised volumes', () => {
  assert.ok(validate_state({}).ok)
  const checked = validate_state(FULL_STATE)
  assert.ok(checked.ok)
  assert.deepEqual(checked.state.default_sink, 'speaker')
  assert.deepEqual(checked.state.streams.firefox.volume, { channels: 2, values: [0x10000, 0x8000] })
  assert.equal(checked.state.streams.firefox.mute, false)
  assert.ok(validate_state({ sinks: { speaker: { volume: null, mute: true } } }).ok)
  const ignored = validate_state({ ...FULL_STATE, extra: 'ignored' })
  assert.ok(ignored.ok)
  assert.equal(ignored.state.extra, undefined)
})

test('validate_state rejects malformed records and volumes', () => {
  assert.ok(has_error(validate_state([]), 'must be an object'))
  assert.ok(has_error(validate_state({ version: 2 }), 'version'))
  assert.ok(has_error(validate_state({ default_sink: 7 }), 'default_sink'))
  assert.ok(has_error(validate_state({ default_source: null }), 'default_source'))
  assert.ok(has_error(validate_state({ sinks: [] }), 'sinks must be an object'))
  assert.ok(has_error(validate_state({ sinks: { ok: 'bad' } }), 'sinks.ok must be an object'))
  assert.ok(has_error(validate_state({ sinks: { ok: { mute: 'yes' } } }), 'mute must be a boolean'))
  assert.ok(has_error(validate_state({ sinks: { ok: { volume: [0x10000, -1] } } }), 'volume is invalid'))
  assert.ok(has_error(validate_state({ sinks: { ok: { volume: [0x10000, 0x80000000] } } }), 'volume is invalid'))
  assert.ok(has_error(validate_state({ sinks: { ok: { volume: { channels: 2, values: [1] } } } }), 'volume is invalid'))
  assert.ok(has_error(validate_state({ streams: { app: { volume: 'loud' } } }), 'volume is invalid'))
  assert.ok(has_error(validate_state({ devices: [] }), 'devices must be an object'))
  assert.ok(has_error(validate_state({ devices: { card: { profile: 'bad' } } }), 'profile is invalid'))
  assert.ok(has_error(validate_state({ devices: { card: { ports: [] } } }), 'ports must be an object'))
  assert.ok(has_error(validate_state({ devices: { card: { ports: { output: 7 } } } }), 'ports.output is invalid'))
})

test('device profile and port entries normalize and round-trip', () => {
  const state = {
    default_sink: 'speaker',
    devices: { card: { profile: 1, ports: { input: '[In] Mic', output: null } } },
  }
  const normalized = normalize_state(state)
  assert.deepEqual(normalized.devices.card, {
    profile: 1,
    ports: { input: '[In] Mic', output: null },
  })
  const serialized = serialize_state(state)
  assert.ok(serialized.ok)
  const parsed = parse_state(serialized.text)
  assert.ok(parsed.ok)
  assert.deepEqual(parsed.state.devices.card, normalized.devices.card)
})

test('serialize_state and parse_state round-trip with errors as values', () => {
  const serialized = serialize_state(FULL_STATE)
  assert.ok(serialized.ok)
  assert.ok(serialized.text.endsWith('\n'))
  const parsed = parse_state(serialized.text)
  assert.ok(parsed.ok)
  assert.deepEqual(parsed.state, serialized.state)
  assert.deepEqual(parsed.state.streams.firefox.volume, { channels: 2, values: [0x10000, 0x8000] })
  assert.ok(has_error(parse_state('{nope'), 'invalid state JSON'))
  assert.ok(has_error(parse_state(12), 'text must be a string'))
  assert.ok(has_error(serialize_state({ version: 9 }), 'version'))
})

test('state_path joins the root and trims trailing slashes', () => {
  assert.equal(state_path('/tmp/audio/'), '/tmp/audio/state.json')
  assert.equal(state_path('/tmp/audio'), '/tmp/audio/state.json')
  assert.equal(state_path('/'), '/state.json')
})

test('load_state handles missing, present, directory and error cases', async () => {
  const missing = await load_state('/tmp/state.json', { stat: async () => null })
  assert.ok(missing.ok)
  assert.equal(missing.missing, true)
  assert.deepEqual(missing.state, empty_state())

  const text = serialize_state(FULL_STATE).text
  const reads = []
  const present = await load_state('/tmp/state.json', {
    stat: async (path) => {
      reads.push(['stat', path])
      return { is_dir: false }
    },
    readFile: async (path, options) => {
      reads.push(['read', path, options.encoding])
      return text
    },
  })
  assert.ok(present.ok)
  assert.equal(present.missing, undefined)
  assert.deepEqual(present.state.default_sink, 'speaker')
  assert.deepEqual(reads, [['stat', '/tmp/state.json'], ['read', '/tmp/state.json', 'utf8']])

  const directory = await load_state('/tmp/state.json', { stat: async () => ({ is_dir: true }) })
  assert.ok(has_error(directory, 'is a directory'))

  const unreadable = await load_state('/tmp/state.json', {
    stat: async () => ({ is_dir: false }),
    readFile: async () => {
      throw new Error('denied')
    },
  })
  assert.ok(has_error(unreadable, 'cannot read'))

  const direct = await load_state('/tmp/state.json', { readFile: async () => text })
  assert.ok(direct.ok)
  assert.equal(direct.state.default_sink, 'speaker')

  const corrupt = await load_state('/tmp/state.json', { readFile: async () => 'nope' })
  assert.ok(has_error(corrupt, 'invalid state JSON'))
})

test('save_state writes atomically through temporary file and rename', async () => {
  const calls = []
  const files = new Map()
  const io = {
    suffix: () => 'fixed',
    mkdir: async (path) => calls.push(['mkdir', path]),
    writeFile: async (path, text) => {
      calls.push(['write', path])
      files.set(path, text)
      return true
    },
    rename: async (from, to) => {
      calls.push(['rename', from, to])
      files.set(to, files.get(from))
      files.delete(from)
      return true
    },
    remove: async (path) => {
      calls.push(['remove', path])
      files.delete(path)
      return true
    },
  }
  const saved = await save_state('/tmp/state/state.json', FULL_STATE, io)
  assert.ok(saved.ok)
  assert.equal(saved.path, '/tmp/state/state.json')
  assert.deepEqual(calls, [
    ['mkdir', '/tmp/state'],
    ['write', '/tmp/state/state.json.tmp-fixed'],
    ['rename', '/tmp/state/state.json.tmp-fixed', '/tmp/state/state.json'],
  ])
  const parsed = parse_state(files.get('/tmp/state/state.json'))
  assert.ok(parsed.ok)
  assert.equal(parsed.state.default_source, 'mic')
  assert.ok(!files.has('/tmp/state/state.json.tmp-fixed'))

  const invalid = await save_state('/tmp/state.json', { version: 5 }, io)
  assert.ok(has_error(invalid, 'version'))
  assert.deepEqual(calls.length, 3)
})

test('save_state cleans up the temporary file when write or rename fails', async () => {
  const removed = []
  const write_fail = await save_state('/tmp/state.json', FULL_STATE, {
    suffix: 'x',
    mkdir: async () => true,
    writeFile: async () => {
      throw new Error('disk full')
    },
    remove: async (path) => {
      removed.push(path)
      return true
    },
  })
  assert.ok(has_error(write_fail, 'cannot write'))
  assert.deepEqual(removed, ['/tmp/state.json.tmp-x'])

  const rename_fail = await save_state('/tmp/state.json', FULL_STATE, {
    suffix: 'y',
    mkdir: async () => true,
    writeFile: async () => true,
    rename: async () => {
      throw new Error('busy')
    },
    remove: async (path) => {
      removed.push(path)
      return true
    },
  })
  assert.ok(has_error(rename_fail, 'cannot replace'))
  assert.deepEqual(removed, ['/tmp/state.json.tmp-x', '/tmp/state.json.tmp-y'])
})
