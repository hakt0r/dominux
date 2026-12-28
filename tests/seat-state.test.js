import { assert, test } from 'test:runner'
import {
  parse_state,
  read_state,
  SEAT_STATES,
  serialize_state,
  state_path,
  validate_state,
  write_state,
} from '../src/seat/state.js'

const record = (overrides = {}) => ({
  seat: 'seat1',
  sessionId: 'dominux-seat1-2',
  display: 2,
  vt: 2,
  vtMode: 'seat',
  state: 'greeter',
  dmPid: 1234,
  serverPid: 1240,
  serverUid: 1000,
  cookieRoot: '/run/dominux/seats/seat1/auth/root-abc',
  cookieUser: '/run/dominux/seats/seat1/auth/user-def',
  displayFile: '/run/dominux/seats/seat1/display.json',
  log: '/run/dominux/seats/seat1/dm-server.log',
  lease: null,
  ...overrides,
})

const memory_io = () => {
  const files = new Map()
  const calls = []
  return {
    files,
    calls,
    io: {
      mkdir: async (path) => {
        calls.push(['mkdir', path])
      },
      write: async (path, text) => {
        calls.push(['write', path])
        files.set(path, text)
      },
      rename: async (from, to) => {
        calls.push(['rename', from, to])
        files.set(to, files.get(from))
        files.delete(from)
      },
      remove: async (path) => {
        calls.push(['remove', path])
        files.delete(path)
      },
      suffix: 'test',
    },
  }
}

await test('validate_state accepts the documented record and normalizes defaults', () => {
  const checked = validate_state(record())
  assert.ok(checked.ok)
  assert.equal(checked.record.seat, 'seat1')
  assert.equal(checked.record.state, 'greeter')
  assert.equal(state_path('seat1'), '/run/dominux/seats/seat1.json')
  assert.equal(state_path('seat1', '/tmp/run'), '/tmp/run/seat1.json')
  const defaults = validate_state({ seat: 'seat0', sessionId: 's', display: 0 })
  assert.ok(defaults.ok)
  assert.equal(defaults.record.vtMode, 'handover')
  assert.equal(defaults.record.state, 'stopped')
  assert.equal(defaults.record.dmPid, null)
  assert.equal(defaults.record.lease, null)
})

await test('all documented seat states are accepted and unknown states rejected', () => {
  for (const state of SEAT_STATES) assert.equal(validate_state(record({ state })).ok, true)
  const bad = validate_state(record({ state: 'paused' }))
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((error) => error.includes('state must be')))
})

await test('validate_state reports every bad field as a value', () => {
  const bad = validate_state({
    seat: 'bad id',
    sessionId: '',
    display: -1,
    vt: 0,
    vtMode: 'mirror',
    state: 'running',
    dmPid: 0,
    serverPid: -2,
    serverUid: -1,
    cookieRoot: '',
    cookieUser: 4,
    displayFile: false,
    log: '',
    lease: { leaseId: -1, fd: -2 },
  })
  assert.equal(bad.ok, false)
  for (
    const needle of [
      'seat',
      'sessionId',
      'display',
      'vt',
      'vtMode',
      'state',
      'dmPid',
      'serverPid',
      'serverUid',
      'cookieRoot',
      'cookieUser',
      'displayFile',
      'log',
      'lease',
    ]
  ) {
    assert.ok(bad.errors.some((error) => error.includes(needle)), `${needle} error present`)
  }
  assert.equal(validate_state(null).ok, false)
})

await test('serialize and parse round-trip and reject malformed JSON', () => {
  const serialized = serialize_state(record({ state: 'session' }))
  assert.ok(serialized.ok)
  assert.ok(serialized.text.endsWith('\n'))
  const parsed = parse_state(serialized.text)
  assert.ok(parsed.ok)
  assert.equal(parsed.record.state, 'session')
  assert.equal(parsed.record.vt, 2)
  assert.equal(parse_state('{bad').ok, false)
  assert.equal(parse_state('{}').ok, false)
  assert.equal(parse_state(null).ok, false)
  assert.equal(serialize_state({ seat: 'nope' }).ok, false)
})

await test('read_state uses the injected reader and reports failures as values', async () => {
  const ok = await read_state('/x/seat.json', { read: async () => serialize_state(record()).text })
  assert.ok(ok.ok)
  assert.equal(ok.record.seat, 'seat1')
  const missing = await read_state('/x/seat.json', {
    read: async () => {
      throw new Error('ENOENT')
    },
  })
  assert.equal(missing.ok, false)
  assert.ok(missing.errors[0].includes('cannot read /x/seat.json'))
})

await test('write_state writes a temp file then renames it atomically', async () => {
  const memory = memory_io()
  const written = await write_state('/run/dominux/seats/seat1.json', record(), memory.io)
  assert.ok(written.ok)
  assert.equal(written.path, '/run/dominux/seats/seat1.json')
  assert.deepEqual(memory.calls.map((call) => call[0]), ['mkdir', 'write', 'rename'])
  assert.equal(memory.calls[1][1], '/run/dominux/seats/seat1.json.tmp-test')
  assert.equal(memory.files.size, 1)
  assert.ok(memory.files.has('/run/dominux/seats/seat1.json'))
})

await test('write_state removes the temp file and preserves the target when rename fails', async () => {
  const memory = memory_io()
  memory.files.set('/run/dominux/seats/seat1.json', 'old')
  const io = {
    ...memory.io,
    rename: async () => {
      throw new Error('EXDEV')
    },
  }
  const written = await write_state('/run/dominux/seats/seat1.json', record(), io)
  assert.equal(written.ok, false)
  assert.ok(written.errors[0].includes('cannot replace'))
  assert.equal(memory.files.get('/run/dominux/seats/seat1.json'), 'old')
  assert.equal([...memory.files.keys()].some((path) => path.includes('.tmp-')), false)
})

await test('write_state rejects invalid records before touching the file system', async () => {
  const memory = memory_io()
  const written = await write_state('/run/dominux/seats/seat1.json', record({ display: -3 }), memory.io)
  assert.equal(written.ok, false)
  assert.equal(memory.calls.length, 0)
  assert.equal(memory.files.size, 0)
})

await test('write_state cleans up when the temp write itself fails', async () => {
  const removed = []
  const io = {
    mkdir: async () => {},
    write: async () => {
      throw new Error('ENOSPC')
    },
    rename: async () => {
      throw new Error('should not rename')
    },
    remove: async (path) => {
      removed.push(path)
    },
    suffix: 'full',
  }
  const written = await write_state('/run/seat.json', record(), io)
  assert.equal(written.ok, false)
  assert.ok(written.errors[0].includes('ENOSPC'))
  assert.deepEqual(removed, ['/run/seat.json.tmp-full'])
})
