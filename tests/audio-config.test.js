// audio config — audio.json defaults, merge, validation and injectable loading.

import { test, assert } from 'test:runner'
import {
  DEFAULT_CONFIG,
  LATENCY_PRESETS,
  config_path,
  default_config,
  load_config,
  normalize_config,
  parse_config,
  validate_config,
} from '../src/audio/config.js'

const has_error = (result, needle) =>
  result.ok === false && result.errors.some((error) => error.includes(needle))

test('defaults enable both protocols, flat volumes off and normal latency', () => {
  const defaults = default_config()
  assert.deepEqual(defaults, {
    latency_preset: 'normal',
    sample_rate: 48000,
    flat_volumes: false,
    suspend_timeout_ms: 5000,
    mlock: false,
    pro_audio: false,
    bt_a2dp: true,
    bt_prefer_default: true,
    protocols: { pulse: true, pipewire: true },
  })
  assert.equal(DEFAULT_CONFIG.flat_volumes, false)
  assert.deepEqual(LATENCY_PRESETS, { low: 64, normal: 128, relaxed: 256 })
  defaults.protocols.pulse = false
  assert.equal(default_config().protocols.pulse, true)
})

test('normalize_config merges partial input with defaults', () => {
  assert.deepEqual(normalize_config({ flat_volumes: true, protocols: { pulse: false } }), {
    latency_preset: 'normal',
    sample_rate: 48000,
    flat_volumes: true,
    suspend_timeout_ms: 5000,
    mlock: false,
    pro_audio: false,
    bt_a2dp: true,
    bt_prefer_default: true,
    protocols: { pulse: false, pipewire: true },
  })
  assert.deepEqual(normalize_config('bad'), default_config())
})

test('validate_config accepts full and partial valid configs', () => {
  const empty = validate_config({})
  assert.ok(empty.ok)
  assert.deepEqual(empty.config, default_config())
  const full = validate_config({
    latency_preset: 'low',
    sample_rate: 44100,
    flat_volumes: true,
    suspend_timeout_ms: 0,
    mlock: true,
    pro_audio: true,
    bt_a2dp: false,
    bt_prefer_default: false,
    protocols: { pulse: false, pipewire: true },
  })
  assert.ok(full.ok)
  assert.deepEqual(full.config, {
    latency_preset: 'low',
    sample_rate: 44100,
    flat_volumes: true,
    suspend_timeout_ms: 0,
    mlock: true,
    pro_audio: true,
    bt_a2dp: false,
    bt_prefer_default: false,
    protocols: { pulse: false, pipewire: true },
  })
  assert.ok(validate_config({ latency_preset: 'relaxed', sample_rate: 192000, suspend_timeout_ms: 3600000 }).ok)
  assert.ok(validate_config({ sample_rate: 8000 }).ok)
})

test('validate_config rejects unknown keys and bad field values', () => {
  assert.ok(has_error(validate_config({ bogus: 1 }), 'unknown config key'))
  assert.ok(has_error(validate_config({ latency_preset: 'fast' }), 'latency_preset'))
  assert.ok(has_error(validate_config({ latency_preset: null }), 'latency_preset'))
  assert.ok(has_error(validate_config({ sample_rate: 7999 }), 'sample_rate'))
  assert.ok(has_error(validate_config({ sample_rate: 192001 }), 'sample_rate'))
  assert.ok(has_error(validate_config({ sample_rate: 48000.5 }), 'sample_rate'))
  assert.ok(has_error(validate_config({ sample_rate: '48000' }), 'sample_rate'))
  assert.ok(has_error(validate_config({ flat_volumes: 'no' }), 'flat_volumes'))
  for (const key of ['mlock', 'pro_audio', 'bt_a2dp', 'bt_prefer_default']) {
    assert.ok(has_error(validate_config({ [key]: 'yes' }), key))
  }
  assert.ok(has_error(validate_config({ suspend_timeout_ms: -1 }), 'suspend_timeout_ms'))
  assert.ok(has_error(validate_config({ suspend_timeout_ms: 3600001 }), 'suspend_timeout_ms'))
  assert.ok(has_error(validate_config({ suspend_timeout_ms: 1.5 }), 'suspend_timeout_ms'))
  assert.ok(has_error(validate_config({ protocols: [] }), 'protocols must be an object'))
  assert.ok(has_error(validate_config({ protocols: null }), 'protocols must be an object'))
  assert.ok(has_error(validate_config({ protocols: { tcp: true } }), 'unknown protocol'))
  assert.ok(has_error(validate_config({ protocols: { pulse: 'yes' } }), 'protocols.pulse'))
  assert.ok(has_error(validate_config({ protocols: { pipewire: 1 } }), 'protocols.pipewire'))
  assert.ok(has_error(validate_config([]), 'audio config must be an object'))
  assert.ok(has_error(validate_config(null), 'audio config must be an object'))
})

test('parse_config reads JSON and reports malformed text', () => {
  const good = parse_config('{"flat_volumes": true}')
  assert.ok(good.ok)
  assert.equal(good.config.flat_volumes, true)
  assert.ok(has_error(parse_config('{nope'), 'invalid audio config JSON'))
  assert.ok(has_error(parse_config(42), 'text must be a string'))
  assert.ok(has_error(parse_config('{"missing": 1}'), 'unknown config key'))
})

test('config_path resolves XDG_CONFIG_HOME and HOME', () => {
  assert.equal(
    config_path({ XDG_CONFIG_HOME: '/x', HOME: '/h' }),
    '/x/dominux/audio.json',
  )
  assert.equal(config_path({ XDG_CONFIG_HOME: '/x/', HOME: '/h' }), '/x/dominux/audio.json')
  assert.equal(config_path({ HOME: '/h/' }), '/h/.config/dominux/audio.json')
  assert.ok(config_path({}) instanceof Error)
})

test('load_config uses injectable io and treats a missing file as defaults', async () => {
  const missing = await load_config({ env: { HOME: '/h' }, io: { stat: async () => null } })
  assert.ok(missing.ok)
  assert.equal(missing.missing, true)
  assert.deepEqual(missing.config, default_config())

  const reads = []
  const present = await load_config({
    path: '/tmp/audio.json',
    io: {
      stat: async (path) => {
        reads.push(['stat', path])
        return { is_dir: false }
      },
      read: async (path, options) => {
        reads.push(['read', path, options.encoding])
        return '{"latency_preset":"low","sample_rate":96000}'
      },
    },
  })
  assert.ok(present.ok)
  assert.equal(present.config.latency_preset, 'low')
  assert.equal(present.config.sample_rate, 96000)
  assert.deepEqual(reads, [['stat', '/tmp/audio.json'], ['read', '/tmp/audio.json', 'utf8']])

  const directory = await load_config({
    path: '/tmp/audio.json',
    io: { stat: async () => ({ is_dir: true }) },
  })
  assert.ok(has_error(directory, 'is a directory'))

  const unreadable = await load_config({
    path: '/tmp/audio.json',
    io: {
      stat: async () => ({ is_dir: false }),
      read: async () => {
        throw new Error('denied')
      },
    },
  })
  assert.ok(has_error(unreadable, 'cannot read'))

  const read_only = await load_config({
    path: '/tmp/audio.json',
    io: { read: async () => '{"flat_volumes":true}' },
  })
  assert.ok(read_only.ok)
  assert.equal(read_only.config.flat_volumes, true)

  const invalid = await load_config({
    path: '/tmp/audio.json',
    io: {
      stat: async () => ({ is_dir: false }),
      read: async () => 'not json',
    },
  })
  assert.ok(has_error(invalid, 'invalid audio config JSON'))
})
