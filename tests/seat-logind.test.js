import { test, assert } from 'test:runner'
import {
  LOGIND_MANAGER,
  LOGIND_PATH,
  LOGIND_SEAT,
  LOGIND_SERVICE,
  LOGIND_SESSION,
  PAUSE_DEVICE,
  RESUME_DEVICE,
  SEAT_PATH_PREFIX,
  SESSION_PATH_PREFIX,
  activate_session,
  activate_session_call,
  fd_token,
  get_seat,
  get_seat_call,
  get_seat_property,
  get_session_by_pid,
  get_session_by_pid_call,
  get_session_property,
  list_seats,
  list_seats_call,
  may_take_control,
  may_take_device,
  parse_get_seat,
  parse_get_session_by_pid,
  parse_list_seats,
  parse_pause_device,
  parse_resume_device,
  parse_seat_properties,
  parse_session_properties,
  parse_take_device,
  parse_void_reply,
  pause_decision,
  read_seat,
  read_session,
  release_control,
  release_control_call,
  release_device,
  release_device_call,
  resolve_fd_token,
  resume_decision,
  seat_path,
  seat_property_options,
  session_path,
  session_property_options,
  take_control,
  take_control_call,
  take_device,
  take_device_call,
  terminate_session,
  terminate_session_call,
  watch_device_signals,
} from '../src/seat/logind.js'

const SEAT_PATH = '/org/freedesktop/login1/seat/seat1'
const SESSION_PATH = '/org/freedesktop/login1/session/c2'

const seat_props = (overrides = {}) => new Map([
  ['Id', 'seat1'],
  ['ActiveSession', ['c2', SESSION_PATH]],
  ['Sessions', [['c2', SESSION_PATH], ['c3', '/org/freedesktop/login1/session/c3']]],
  ['CanGraphical', true],
  ['CanMultiSession', true],
  ...Object.entries(overrides),
])

const session_props = (overrides = {}) => new Map([
  ['Seat', ['seat1', SEAT_PATH]],
  ['VTNr', 2],
  ['Display', ':2'],
  ['Active', true],
  ['State', 'active'],
  ['User', [1000, '/org/freedesktop/login1/user/_1000']],
  ['Remote', false],
  ...Object.entries(overrides),
])

const fake_bus = (config = {}) => {
  const calls = []
  const handlers = []
  const properties = config.properties ?? new Map()
  const replies = config.replies ?? new Map()
  return {
    calls,
    handlers,
    async call(request) {
      calls.push(request)
      const reply = replies.get(request.member)
      if (typeof reply === 'function') return reply(request)
      if (reply instanceof Error) return reply
      if (reply !== undefined) return reply
      return new Error(`unexpected ${request.member}`)
    },
    async get_property(request) {
      calls.push({ ...request, member: 'get_property' })
      const value = properties instanceof Map ? properties.get(request.name) : properties[request.name]
      if (value instanceof Error) return value
      if (value === undefined) return new Error(`missing property ${request.name}`)
      return value
    },
    on(rule, handler) {
      const entry = { rule, handler, active: true }
      handlers.push(entry)
      return () => {
        entry.active = false
      }
    },
  }
}

await test('manager call builders produce login1 method shapes and reject bad args', () => {
  const list = list_seats_call()
  assert.ok(list.ok)
  assert.deepEqual(list.request, {
    destination: LOGIND_SERVICE,
    path: LOGIND_PATH,
    interface: LOGIND_MANAGER,
    member: 'ListSeats',
    signature: '',
    body: [],
  })
  const get_seat_call_result = get_seat_call('seat1')
  assert.deepEqual(get_seat_call_result.request.body, ['seat1'])
  assert.equal(get_seat_call_result.request.signature, 's')
  assert.equal(get_seat_call('').ok, false)
  const by_pid = get_session_by_pid_call(4242)
  assert.equal(by_pid.request.member, 'GetSessionByPID')
  assert.equal(by_pid.request.signature, 'u')
  assert.deepEqual(by_pid.request.body, [4242])
  assert.equal(get_session_by_pid_call(0).ok, false)
  assert.equal(get_session_by_pid_call(-1).ok, false)
  assert.equal(get_session_by_pid_call('1').ok, false)
  assert.equal(activate_session_call('c2').request.member, 'ActivateSession')
  assert.equal(terminate_session_call('c2').request.member, 'TerminateSession')
  assert.equal(activate_session_call(null).ok, false)
})

await test('session method builders target the session path and validate arguments', () => {
  assert.equal(seat_path('seat1'), `${SEAT_PATH_PREFIX}seat1`)
  assert.equal(session_path('c2'), `${SESSION_PATH_PREFIX}c2`)
  assert.equal(seat_path(SEAT_PATH), SEAT_PATH)
  const control = take_control_call('c2')
  assert.equal(control.request.path, SESSION_PATH)
  assert.equal(control.request.interface, LOGIND_SESSION)
  assert.equal(control.request.member, 'TakeControl')
  assert.equal(control.request.signature, 'b')
  assert.deepEqual(control.request.body, [false])
  assert.deepEqual(take_control_call(SESSION_PATH, true).request.body, [true])
  assert.equal(take_control_call('c2', 'yes').ok, false)
  assert.equal(release_control_call('c2').request.member, 'ReleaseControl')
  assert.equal(release_control_call('c2').request.signature, '')
  const take = take_device_call('c2', 13, 64)
  assert.equal(take.request.member, 'TakeDevice')
  assert.equal(take.request.signature, 'uu')
  assert.deepEqual(take.request.body, [13, 64])
  assert.equal(take_device_call('c2', -1, 64).ok, false)
  assert.equal(release_device_call('c2', 13, 64).request.member, 'ReleaseDevice')
  assert.equal(release_device_call('', 13, 64).ok, false)
})

await test('property option builders name known properties on seat and session interfaces', () => {
  const seat_options = seat_property_options('seat1', 'ActiveSession')
  assert.ok(seat_options.ok)
  assert.deepEqual(seat_options.options, {
    destination: LOGIND_SERVICE,
    path: SEAT_PATH,
    interface: LOGIND_SEAT,
    name: 'ActiveSession',
  })
  const session_options = session_property_options(SESSION_PATH, 'VTNr')
  assert.equal(session_options.options.interface, LOGIND_SESSION)
  assert.equal(session_options.options.name, 'VTNr')
  assert.equal(seat_property_options('seat1', 'Bogus').ok, false)
  assert.equal(session_property_options('c2', 'Id').ok, false)
  assert.equal(seat_property_options('', 'Id').ok, false)
})

await test('seat and session property parsers handle structs, variants and type errors', () => {
  const seat = parse_seat_properties(seat_props())
  assert.ok(seat.ok)
  assert.deepEqual(seat.seat, {
    id: 'seat1',
    activeSession: { id: 'c2', path: SESSION_PATH },
    sessions: [
      { id: 'c2', path: SESSION_PATH },
      { id: 'c3', path: '/org/freedesktop/login1/session/c3' },
    ],
    canGraphical: true,
    canMultiSession: true,
  })
  const plain = parse_seat_properties({
    Id: { signature: 's', value: 'seat0' },
    ActiveSession: ['', '/'],
    Sessions: [],
  })
  assert.ok(plain.ok)
  assert.equal(plain.seat.id, 'seat0')
  assert.equal(plain.seat.activeSession, null)
  assert.equal(plain.seat.canGraphical, false)

  const session = parse_session_properties(session_props())
  assert.ok(session.ok)
  assert.deepEqual(session.session, {
    seat: { id: 'seat1', path: SEAT_PATH },
    vt: 2,
    display: ':2',
    active: true,
    state: 'active',
    user: { uid: 1000, path: '/org/freedesktop/login1/user/_1000' },
    remote: false,
  })
  const no_vt = parse_session_properties({ Seat: ['seat0', SEAT_PATH], VTNr: 0, Display: '', Remote: true })
  assert.ok(no_vt.ok)
  assert.equal(no_vt.session.vt, null)
  assert.equal(no_vt.session.display, null)
  assert.equal(no_vt.session.remote, true)

  const bad_seat = parse_seat_properties({ Id: '', CanGraphical: 'yes', Sessions: 'nope' })
  assert.equal(bad_seat.ok, false)
  assert.ok(bad_seat.errors.some((error) => error.includes('Id')))
  assert.ok(bad_seat.errors.some((error) => error.includes('CanGraphical')))
  assert.ok(bad_seat.errors.some((error) => error.includes('Sessions')))
  const bad_session = parse_session_properties({ VTNr: -1, User: [1000, '/bad'], Remote: 1 })
  assert.equal(bad_session.ok, false)
  assert.ok(bad_session.errors.some((error) => error.includes('VTNr')))
  assert.ok(bad_session.errors.some((error) => error.includes('Remote')))
})

await test('reply parsers return values for success and errors as values for failures', () => {
  assert.deepEqual(parse_list_seats([[SEAT_PATH]]), { ok: true, seats: [SEAT_PATH] })
  assert.equal(parse_list_seats([['not-a-path']]).ok, false)
  assert.equal(parse_list_seats([]).ok, false)
  const failed = parse_list_seats(new Error('logind gone'))
  assert.equal(failed.ok, false)
  assert.deepEqual(failed.errors, ['logind gone'])
  assert.equal(parse_get_seat([SEAT_PATH]).path, SEAT_PATH)
  assert.equal(parse_get_seat([]).ok, false)
  assert.equal(parse_get_session_by_pid([SESSION_PATH]).path, SESSION_PATH)
  assert.equal(parse_get_session_by_pid(new Error('no session')).ok, false)
  assert.equal(parse_void_reply([]).ok, true)
  assert.equal(parse_void_reply(new Error('denied')).ok, false)
  assert.equal(parse_void_reply('not-body').ok, false)
})

await test('bus methods call login1 and propagate bus errors', async () => {
  const bus = fake_bus({
    replies: new Map([
      ['ListSeats', [[SEAT_PATH]]],
      ['GetSeat', [SEAT_PATH]],
      ['GetSessionByPID', [SESSION_PATH]],
      ['ActivateSession', []],
      ['TerminateSession', []],
      ['TakeControl', []],
      ['ReleaseControl', []],
      ['ReleaseDevice', []],
    ]),
  })
  assert.deepEqual((await list_seats(bus)).seats, [SEAT_PATH])
  assert.equal((await get_seat(bus, 'seat1')).path, SEAT_PATH)
  assert.equal((await get_session_by_pid(bus, 4242)).path, SESSION_PATH)
  assert.ok((await activate_session(bus, 'c2')).ok)
  assert.ok((await terminate_session(bus, 'c2')).ok)
  assert.ok((await take_control(bus, 'c2', true)).ok)
  assert.ok((await release_control(bus, 'c2')).ok)
  assert.ok((await release_device(bus, 'c2', 13, 64)).ok)
  assert.deepEqual(bus.calls.map((call) => call.member), [
    'ListSeats', 'GetSeat', 'GetSessionByPID', 'ActivateSession',
    'TerminateSession', 'TakeControl', 'ReleaseControl', 'ReleaseDevice',
  ])
  assert.equal(bus.calls[5].request?.path, undefined)
  assert.equal(bus.calls[5].path, SESSION_PATH)

  const failing = fake_bus({
    replies: new Map([
      ['ListSeats', new Error('No logind')],
      ['GetSessionByPID', new Error('No session for PID')],
    ]),
  })
  const list = await list_seats(failing)
  assert.equal(list.ok, false)
  assert.ok(list.errors[0].includes('No logind'))
  const no_session = await get_session_by_pid(failing, 999)
  assert.equal(no_session.ok, false)
  assert.ok(no_session.errors[0].includes('No session'))
  assert.equal((await get_seat(failing, '')).ok, false)
})

await test('read_seat and read_session gather properties through get_property', async () => {
  const bus = fake_bus({ properties: new Map([...seat_props(), ...session_props()]) })
  const seat = await read_seat(bus, 'seat1')
  assert.ok(seat.ok)
  assert.equal(seat.seat.path, SEAT_PATH)
  assert.equal(seat.seat.id, 'seat1')
  assert.equal(seat.seat.activeSession.id, 'c2')
  assert.equal(bus.calls.filter((call) => call.member === 'get_property').length, 5)
  assert.ok(bus.calls.every((call) => call.destination === LOGIND_SERVICE))

  const session = await read_session(bus, 'c2')
  assert.ok(session.ok)
  assert.equal(session.session.path, SESSION_PATH)
  assert.equal(session.session.vt, 2)
  assert.equal(session.session.user.uid, 1000)
  const single = await get_seat_property(bus, 'seat1', 'CanGraphical')
  assert.equal(single.ok, true)
  assert.equal(single.value, true)
  const single_session = await get_session_property(bus, 'c2', 'State')
  assert.equal(single_session.value, 'active')
  assert.equal((await get_seat_property(bus, 'seat1', 'Nope')).ok, false)

  const missing = fake_bus({ properties: new Map([['Id', new Error('logind gone')]]) })
  const failed = await read_seat(missing, 'seat1')
  assert.equal(failed.ok, false)
  assert.ok(failed.errors.some((error) => error.includes('logind gone')))
  assert.equal((await read_session({}, 'c2')).ok, false)
})

await test('fd tokens resolve h indexes and TakeDevice reports paused devices', async () => {
  const token = fd_token(1)
  assert.deepEqual(token.token, { index: 1 })
  assert.equal(fd_token(-1).ok, false)
  assert.deepEqual(resolve_fd_token(token.token, [30, 31]), { ok: true, fd: 31, index: 1 })
  assert.equal(resolve_fd_token({ index: 2 }, [30, 31]).ok, false)
  assert.equal(resolve_fd_token({ index: 0 }, [-1]).ok, false)

  const parsed = parse_take_device([0, true], [42])
  assert.ok(parsed.ok)
  assert.equal(parsed.fd, 42)
  assert.equal(parsed.paused, true)
  assert.deepEqual(parsed.token, { index: 0 })
  assert.equal(parse_take_device([1, false], [42]).ok, false)
  assert.equal(parse_take_device([0, 'no'], [42]).ok, false)
  assert.equal(parse_take_device(new Error('failed'), [42]).ok, false)

  const bus = fake_bus({ replies: new Map([['TakeDevice', [0, true]]]) })
  const taken = await take_device(bus, 'c2', 13, 64, { fds: [42] })
  assert.ok(taken.ok)
  assert.deepEqual(taken.device, { major: 13, minor: 64 })
  assert.equal(taken.fd, 42)
  assert.deepEqual(taken.token, { index: 0 })
  assert.equal(taken.paused, true)
  assert.deepEqual(bus.calls[0].body, [13, 64])
})

await test('PauseDevice and ResumeDevice parse and drive pure pause/resume decisions', () => {
  const paused = parse_pause_device([13, 64, 'pause'])
  assert.ok(paused.ok)
  assert.deepEqual(paused.pause, { major: 13, minor: 64, type: 'pause' })
  assert.equal(parse_pause_device([13, 64, 'other']).ok, false)
  assert.equal(parse_pause_device([-1, 64, 'pause']).ok, false)
  assert.equal(parse_pause_device(new Error('gone')).ok, false)

  assert.deepEqual(pause_decision(paused.pause), {
    ok: true, action: 'release', release: true, close: false, wait: true,
  })
  assert.deepEqual(pause_decision({ major: 13, minor: 64, type: 'force' }), {
    ok: true, action: 'release', release: true, close: false, wait: false,
  })
  assert.deepEqual(pause_decision({ major: 13, minor: 64, type: 'gone' }), {
    ok: true, action: 'close', release: false, close: true, wait: false,
  })
  assert.equal(pause_decision({ major: 13, minor: 64, type: 'nope' }).ok, false)
  assert.equal(pause_decision(null).ok, false)

  const resumed = parse_resume_device([13, 64, 0], [77])
  assert.ok(resumed.ok)
  assert.equal(resumed.resume.fd, 77)
  assert.deepEqual(resumed.resume.token, { index: 0 })
  assert.equal(parse_resume_device([13, 64, 0], []).ok, false)
  assert.equal(parse_resume_device([13, 64], [77]).ok, false)
  assert.deepEqual(resume_decision(resumed.resume), { ok: true, action: 'resume', fd: 77, resumed: true })
  assert.equal(resume_decision({ major: 13, minor: 64 }).ok, false)
  assert.equal(resume_decision(null).ok, false)
})

await test('may_take_control and may_take_device enforce seat, active, remote and controller rules', () => {
  const session = {
    path: SESSION_PATH,
    seat: { id: 'seat1', path: SEAT_PATH },
    active: true,
    remote: false,
  }
  assert.equal(may_take_control(session).ok, true)
  assert.ok(may_take_control(session, { seat: { id: 'seat1', activeSession: { id: 'c2', path: SESSION_PATH } } }).ok)
  assert.equal(may_take_control(session, { seat: { id: 'seat1', activeSession: { id: 'c9', path: '/x' } } }).ok, false)
  assert.equal(may_take_control(session, { seat: { id: 'seat9' } }).ok, false)
  assert.equal(may_take_control({ ...session, remote: true }).ok, false)
  assert.equal(may_take_control({ ...session, active: false }).ok, false)
  assert.equal(may_take_control({ ...session, seat: null }).ok, false)
  assert.equal(may_take_control(null).ok, false)
  assert.equal(may_take_control({ session: true }).ok, false)
  assert.equal(may_take_control(session, { controller: 'c9' }).ok, false)
  assert.equal(may_take_control(session, { controller: 'c9', force: true }).ok, true)
  assert.equal(may_take_control(session, { controller: 'c2' }).ok, true)

  assert.equal(may_take_device(session, { major: 13, minor: 64 }).ok, true)
  assert.equal(may_take_device(session, { major: 13, minor: 64, deviceSeat: 'seat1' }).ok, true)
  assert.equal(may_take_device(session, { major: 13, minor: 64, deviceSeat: 'seat9' }).ok, false)
  assert.equal(may_take_device(session, { major: 13, minor: 64, controller: 'c9' }).ok, false)
  assert.equal(may_take_device(session, { major: -1, minor: 64 }).ok, false)
  assert.equal(may_take_device({ ...session, active: false }, { major: 13, minor: 64 }).ok, false)
  assert.equal(may_take_device(null, { major: 13, minor: 64 }).ok, false)
})

await test('watch_device_signals subscribes to PauseDevice and ResumeDevice and dispatches parsed values', () => {
  const bus = fake_bus()
  const seen = []
  const errors = []
  const watched = watch_device_signals(bus, 'c2', {
    on_pause: (pause) => seen.push(['pause', pause]),
    on_resume: (resume) => seen.push(['resume', resume]),
    on_error: (failure) => errors.push(failure),
  })
  assert.ok(watched.ok)
  assert.equal(bus.handlers.length, 2)
  assert.deepEqual(bus.handlers[0].rule, {
    type: 'signal',
    path: SESSION_PATH,
    interface: LOGIND_SESSION,
    member: PAUSE_DEVICE,
  })
  assert.equal(bus.handlers[1].rule.member, RESUME_DEVICE)
  bus.handlers[0].handler({ body: [13, 64, 'pause'], fds: [] })
  bus.handlers[1].handler({ body: [13, 64, 0], fds: [91] })
  assert.deepEqual(seen, [
    ['pause', { major: 13, minor: 64, type: 'pause' }],
    ['resume', { major: 13, minor: 64, fd: 91, fdIndex: 0, token: { index: 0 } }],
  ])
  bus.handlers[0].handler([13, 64, 'bogus'])
  assert.equal(errors.length, 1)
  assert.equal(errors[0].ok, false)
  watched.close()
  assert.ok(bus.handlers.every((entry) => entry.active === false))
  assert.equal(watch_device_signals({}, 'c2').ok, false)
  assert.equal(watch_device_signals(bus, '').ok, false)
})
