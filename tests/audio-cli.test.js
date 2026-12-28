// audio CLI — thin control-socket status/diagnostics client commands.

import { assert, test } from 'test:runner'
import { AUDIO_USAGE, run } from '../tools/cli/audio.js'

const recorder = (responses = {}) => {
  const requests = []
  const request = async (value) => {
    requests.push(value)
    const handler = responses[value.op]
    if (typeof handler === 'function') return handler(value)
    return handler ?? { ok: true }
  }
  return { requests, request }
}

const capture = async (argv, responses, extra = {}) => {
  const lines = []
  const errors = []
  const { requests, request } = recorder(responses)
  const code = await run(argv, extra.flags ?? {}, {
    request,
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    ...extra,
  })
  return { code, out: lines, err: errors, requests }
}

const STATUS = {
  ok: true,
  status: 'pulse ready; 2 sinks; 1 sources; 1 clients',
  degraded: '',
  sinks: 2,
  sources: 1,
  cards: 1,
  modules: 3,
  clients: 1,
  stats: { xruns: 4, underruns: 1, overflows: 2 },
}

test('status and devices verbs print diagnostics and honour --json', async () => {
  const status = await capture(['status'], { status: STATUS })
  assert.equal(status.code, 0)
  assert.ok(status.out.some((line) => line.includes('xruns:    4')))
  const json = await capture(['--json', 'status'], { status: STATUS })
  assert.deepEqual(JSON.parse(json.out[0]), STATUS)
  const devices = await capture(['devices'], {
    devices: {
      ok: true,
      devices: [{
        id: 10,
        name: 'alsa_card.test',
        profile: 1,
        profiles: [{}, {}],
        ports: [{ index: 0, name: '[Out] Speaker', active: true }],
      }],
    },
  })
  assert.equal(devices.code, 0)
  assert.ok(devices.out[0].includes('alsa_card.test'))
  assert.ok(devices.out[0].includes('profile=1/2'))
  assert.ok(devices.out[0].includes('[Out] Speaker'))
})

test('default, volume, mute and suspend map flags onto control requests', async () => {
  const snapshot = { ok: true, state: { sink: 'speaker', source: 'mic' } }
  const shown = await capture(['default'], { snapshot })
  assert.equal(shown.code, 0)
  assert.ok(shown.out[0].includes('speaker'))
  assert.ok(shown.out[1].includes('mic'))

  const set = await capture(['default', 'speaker', '--source'], {})
  assert.deepEqual(set.requests, [{ op: 'set_default', name: 'speaker', source: true }])

  const volume = await capture(['volume', '--source', '50'], {})
  assert.deepEqual(volume.requests, [{ op: 'set_volume', kind: 'source', percent: 50 }])

  const stream = await capture(['volume', '--stream', '--direction', 'record', '--index', '2', '25'], {})
  assert.deepEqual(stream.requests, [{
    op: 'set_volume',
    kind: 'stream',
    index: 2,
    direction: 'record',
    percent: 25,
  }])

  const mute = await capture(['mute', 'on', '--name', 'alsa_output.test'], {})
  assert.deepEqual(mute.requests, [{ op: 'set_mute', kind: 'sink', name: 'alsa_output.test', mute: true }])

  const merged = await capture(['volume'], {}, { flags: { source: '50' } })
  assert.deepEqual(merged.requests, [{ op: 'set_volume', kind: 'source', percent: 50 }])
  const merged_move = await capture(['move', 'speaker'], {}, { flags: { record: '0' } })
  assert.deepEqual(merged_move.requests, [{
    op: 'move',
    index: 0,
    kind: 'source_output',
    device: 'speaker',
  }])

  const suspend = await capture(['suspend', 'source', 'mic', 'off'], {})
  assert.deepEqual(suspend.requests, [{ op: 'suspend', kind: 'source', name: 'mic', suspend: false }])
})

test('profile, port, move and module verbs send mutation requests', async () => {
  const profile = await capture(['profile', '10', 'off'], {})
  assert.deepEqual(profile.requests, [{ op: 'set_profile', id: 10, profile: 'off' }])
  const indexed = await capture(['profile', '10', '2'], {})
  assert.deepEqual(indexed.requests, [{ op: 'set_profile', id: 10, profile: 2 }])

  const port = await capture(['port', '10', '3', 'output'], {})
  assert.deepEqual(port.requests, [{ op: 'set_port', id: 10, direction: 'output', port: 3 }])

  const move = await capture(['move', '2', 'speaker', 'record'], {})
  assert.deepEqual(move.requests, [{ op: 'move', index: 2, kind: 'source_output', device: 'speaker' }])

  const load = await capture(['load-module', 'module-null-sink', 'sink_name=nullout'], {
    load_module: { ok: true, index: 3 },
  })
  assert.equal(load.code, 0)
  assert.ok(load.out[0].includes('3'))
  assert.deepEqual(load.requests, [{
    op: 'load_module',
    name: 'module-null-sink',
    argument: 'sink_name=nullout',
  }])

  const unload = await capture(['unload-module', '3'], {})
  assert.deepEqual(unload.requests, [{ op: 'unload_module', index: 3 }])

  const rescan = await capture(['rescan'], {})
  assert.deepEqual(rescan.requests, [{ op: 'rescan' }])
})

test('CLI errors are messages with exit codes and help prints usage', async () => {
  const failed = await capture(['status'], { status: { ok: false, error: 'audio target not found' } })
  assert.equal(failed.code, 1)
  assert.ok(failed.err[0].includes('audio target not found'))

  const missing = await capture(['volume'], {})
  assert.equal(missing.code, 2)
  const unknown = await capture(['nope'], {})
  assert.equal(unknown.code, 2)
  assert.ok(unknown.err[0].includes('unknown audio verb'))

  const help = await capture(['--help'], {})
  assert.equal(help.code, 0)
  assert.equal(help.out[0], AUDIO_USAGE)

  const error_value = await capture(['status'], {}, {
    request: async () => new Error('ENOENT'),
  })
  assert.equal(error_value.code, 1)
  assert.ok(error_value.err[0].includes('ENOENT'))
})
