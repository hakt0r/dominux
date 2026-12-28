import { assert, test } from 'test:runner'
import {
  check_fresh_cookies,
  cookie_paths_of,
  display_of_parked,
  is_parked_file,
  list_parked,
  normalize_parked,
  park_policy,
  parked_for_vt,
  parked_session_path,
  parse_parked,
  read_parked,
  remove_parked,
  resume_target,
  serialize_parked,
  validate_parked,
  write_parked,
} from '../src/seat/parking.js'
import { build_parked, create_park_registry } from '../tools/session/parking.js'

const record = (overrides = {}) => ({
  seat: 'seat1',
  sessionId: 'dominux-seat1-2',
  display: 2,
  vt: 2,
  vtMode: 'handover',
  profile: 'dominux',
  serverPid: 4242,
  uid: 1000,
  cookieRoot: '/run/dominux/seats/seat1/auth/root-a',
  cookieUser: '/run/dominux/seats/seat1/auth/user-a',
  displayFile: '/run/dominux/seats/seat1/display.json',
  log: '/run/dominux/seats/seat1/dm-server.log',
  logindSessionId: 'c2',
  lease: null,
  parkedAt: '2025-01-01T00:00:00.000Z',
  ...overrides,
})

const memory_io = () => {
  const files = new Map()
  const dirs = new Set()
  const calls = []
  const io = {
    mkdir: async (path) => {
      calls.push(['mkdir', path])
      dirs.add(path)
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
    read: async (path) => {
      if (!files.has(path)) throw new Error('ENOENT')
      return files.get(path)
    },
    readDir: async (path) => {
      const prefix = `${path}/`
      return [...files.keys()].filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map((key) => ({ name: key.slice(prefix.length) }))
    },
  }
  return { files, dirs, calls, io }
}

await test('parked session records round-trip and reject malformed fields', () => {
  const parked_path = parked_session_path('seat1', 2)
  assert.equal(parked_path, '/run/dominux/seats/seat1/parked-2.json')
  assert.equal(display_of_parked('parked-2.json'), 2)
  assert.equal(is_parked_file('parked-2.json'), true)
  assert.equal(is_parked_file('seat1.json'), false)
  assert.ok(validate_parked(record()).ok)
  assert.equal(normalize_parked({}).profile, 'dominux')
  const serialized = serialize_parked(record())
  assert.ok(serialized.ok)
  assert.ok(serialized.text.endsWith('\n'))
  assert.deepEqual(parse_parked(serialized.text).record, record())
  assert.equal(parse_parked('{bad').ok, false)
  assert.equal(parse_parked(null).ok, false)
  assert.equal(serialize_parked(record({ serverPid: null })).ok, false)
  assert.equal(validate_parked(null).ok, false)
  const bad = validate_parked({
    seat: 'bad id',
    sessionId: '',
    display: -1,
    vt: 0,
    vtMode: 'mirror',
    profile: '',
    serverPid: 0,
    uid: -1,
    cookieRoot: '',
    cookieUser: 4,
    logindSessionId: '',
    parkedAt: '',
    lease: 'x',
  })
  assert.equal(bad.ok, false)
  for (
    const needle of [
      'seat',
      'sessionId',
      'display',
      'vt',
      'vtMode',
      'profile',
      'serverPid',
      'uid',
      'cookieRoot',
      'cookieUser',
      'logindSessionId',
      'parkedAt',
      'lease',
    ]
  ) {
    assert.ok(bad.errors.some((error) => error.includes(needle)), `${needle} error present`)
  }
  assert.equal(resume_target(null), null)
  assert.deepEqual(resume_target(record()), {
    seat: 'seat1',
    sessionId: 'dominux-seat1-2',
    display: 2,
    vt: 2,
    vtMode: 'handover',
    logindSessionId: 'c2',
  })
  assert.equal(parked_for_vt([record({ vt: 1 }), record({ vt: 2 })], 2).vt, 2)
})

await test('parked files write atomically, list and remove through injected io', async () => {
  const memory = memory_io()
  const path = parked_session_path('seat1', 2, '/run')
  const written = await write_parked(path, record(), { ...memory.io, suffix: 'test' })
  assert.ok(written.ok)
  assert.deepEqual(memory.calls.slice(0, 3), [
    ['mkdir', '/run/seats/seat1'],
    ['write', `${path}.tmp-test`],
    ['rename', `${path}.tmp-test`, path],
  ])
  const read = await read_parked(path, memory.io)
  assert.equal(read.record.serverPid, 4242)
  const second = await write_parked(parked_session_path('seat1', 3, '/run'), record({ display: 3, vt: 3 }), memory.io)
  assert.ok(second.ok)
  const listed = await list_parked('seat1', '/run', memory.io)
  assert.ok(listed.ok)
  assert.deepEqual(listed.records.map((entry) => entry.display), [2, 3])
  await remove_parked(path, memory.io)
  assert.equal((await read_parked(path, memory.io)).ok, false)
  assert.deepEqual((await list_parked('seat1', '/run', memory.io)).records.map((entry) => entry.display), [3])
  assert.equal((await write_parked(path, record({ display: -1 }), memory.io)).ok, false)
})

await test('a parked session keeps its cookie and a new login must not reuse it', () => {
  const parked = record()
  assert.deepEqual(cookie_paths_of(parked), [parked.cookieRoot, parked.cookieUser])
  assert.equal(check_fresh_cookies(parked, { root: '/run/a/root-b', user: '/run/a/user-b' }).ok, true)
  assert.equal(check_fresh_cookies([parked], { root: '/run/a/root-b', user: '/run/a/user-b' }).ok, true)
  const reused_root = check_fresh_cookies(parked, { root: parked.cookieRoot, user: '/run/a/user-b' })
  assert.equal(reused_root.ok, false)
  assert.ok(reused_root.errors[0].includes('already in use'))
  const reused_user = check_fresh_cookies(parked, { root: '/run/a/root-b', user: parked.cookieUser })
  assert.equal(reused_user.ok, false)
  assert.equal(check_fresh_cookies(parked, { root: '/run/a/same', user: '/run/a/same' }).ok, false)
  assert.equal(check_fresh_cookies(parked, null).ok, false)
})

await test('parking policy parks handover servers on their VT and never gates headless sessions', () => {
  assert.deepEqual(park_policy({ vtMode: 'handover', fastSwitch: true }), {
    park: true,
    keepServer: true,
    keepCookies: true,
    keepDisplay: true,
    releaseMaster: true,
    activateOnResume: true,
  })
  const seat = park_policy({ vtMode: 'seat', fastSwitch: true })
  assert.equal(seat.park, true)
  assert.equal(seat.releaseMaster, false)
  assert.equal(seat.activateOnResume, true)
  assert.equal(park_policy({ vtMode: 'none', fastSwitch: true }).park, false)
  assert.equal(park_policy({ vtMode: 'handover', fastSwitch: false }).park, false)
})

await test('the park registry keeps parked servers, resumes via logind or VT and drops stale cookies', async () => {
  const memory = memory_io()
  const registry = create_park_registry({
    runDir: '/run',
    io: memory.io,
    now: () => Date.parse('2025-02-03T04:05:06Z'),
  })
  const parked = build_parked({
    seat: 'seat1',
    display: 2,
    vt: 2,
    vtMode: 'handover',
    profile: 'dominux',
    sessionId: 'dominux-seat1-2',
    serverPid: 500,
    uid: 1000,
    cookies: { root: '/run/a/root-1', user: '/run/a/user-1' },
    displayFile: '/run/seats/seat1/display.json',
    log: '/run/seats/seat1/dm-server.log',
    logindSessionId: 'c2',
    now: () => Date.parse('2025-02-03T04:05:06Z'),
  })
  assert.equal(parked.parkedAt, '2025-02-03T04:05:06.000Z')
  const written = await registry.park(parked)
  assert.ok(!(written instanceof Error), written?.message)
  assert.ok(memory.files.has('/run/seats/seat1/parked-2.json'))
  const found = await registry.read('seat1', 2)
  assert.equal(found.record.serverPid, 500)
  assert.equal((await registry.list('seat1')).records.length, 1)
  assert.equal(registry.path_of('seat1', 2), '/run/seats/seat1/parked-2.json')
  assert.equal(check_fresh_cookies(found.record, { root: parked.cookieRoot, user: '/run/a/user-2' }).ok, false)

  const activated = []
  const via_logind = await registry.resume('seat1', 2, {
    logind: {
      activate_session: async (id) => {
        activated.push(id)
        return { ok: true }
      },
    },
    switch_vt: async () => {
      throw new Error('VT switch must not run when logind succeeds')
    },
  })
  assert.equal(via_logind.ok, true)
  assert.equal(via_logind.via, 'logind')
  assert.deepEqual(activated, ['c2'])

  const failed_logind = await registry.resume('seat1', 2, {
    logind: { activate_session: async () => ({ ok: false, errors: ['denied'] }) },
  })
  assert.equal(failed_logind.ok, false)
  assert.ok(failed_logind.errors.includes('denied'))

  await registry.park(
    record({ seat: 'seat2', display: 3, vt: 3, logindSessionId: null, cookieRoot: '/a/root', cookieUser: '/a/user' }),
  )
  const switches = []
  const via_vt = await registry.resume('seat2', 3, {
    switch_vt: async (vt) => {
      switches.push(vt)
      return true
    },
  })
  assert.equal(via_vt.ok, true)
  assert.equal(via_vt.via, 'vt')
  assert.deepEqual(switches, [3])

  const no_switcher = await registry.resume('seat2', 3)
  assert.equal(no_switcher.ok, true)
  assert.equal(no_switcher.via, null)

  const parked_headless = await registry.resume('seat2', 3, { switch_vt: async () => true })
  assert.equal(parked_headless.target.vt, 3)
  const stale = await registry.park(record({
    display: 4,
    vt: 4,
    cookieRoot: parked.cookieRoot,
    cookieUser: '/run/a/user-new',
  }))
  assert.ok(stale instanceof Error, 'a parked login refuses to reuse another parked cookie')
  assert.ok(stale.message.includes('already in use'))
  const unparked = await registry.unpark('seat1', 2)
  assert.equal(unparked.ok, true)
  assert.equal(memory.files.has('/run/seats/seat1/parked-2.json'), false)
  assert.equal((await registry.resume('seat1', 2)).ok, false)
  assert.ok((await registry.park(record({ display: -1 }))) instanceof Error)
})
