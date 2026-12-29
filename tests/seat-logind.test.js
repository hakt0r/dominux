import { assert, test } from 'test:runner'
import {
  activate_session,
  activate_session_call,
  get_seat,
  get_seat_call,
  get_session_by_pid,
  get_session_by_pid_call,
  list_seats,
  list_seats_call,
  LOGIND_MANAGER,
  LOGIND_PATH,
  LOGIND_SEAT,
  LOGIND_SERVICE,
  LOGIND_SESSION,
  parse_get_seat,
  parse_get_session_by_pid,
  parse_list_seats,
  parse_seat_properties,
  parse_session_properties,
  parse_void_reply,
  release_control,
  release_control_call,
  release_device,
  release_device_call,
  seat_path,
  SEAT_PATH_PREFIX,
  seat_property_options,
  session_path,
  SESSION_PATH_PREFIX,
  session_property_options,
  take_control,
  take_control_call,
  take_device_call,
  terminate_session,
  terminate_session_call,
} from '../src/seat/logind.js'
import { fake_bus, SEAT_PATH, seat_props, SESSION_PATH, session_props } from './seat-logind-helpers.js'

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
  assert.equal(session_path('598'), `${SESSION_PATH_PREFIX}_3598`)
  assert.equal(session_path({ id: '598' }), `${SESSION_PATH_PREFIX}_3598`)
  assert.equal(session_path({ id: 'c2', path: SESSION_PATH }), SESSION_PATH)
  assert.equal(take_device_call({ id: 'c2', path: SESSION_PATH }, 13, 64).request.path, SESSION_PATH)
  assert.equal(take_control_call({ id: 'c2', path: SESSION_PATH }).request.path, SESSION_PATH)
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
    'ListSeats',
    'GetSeat',
    'GetSessionByPID',
    'ActivateSession',
    'TerminateSession',
    'TakeControl',
    'ReleaseControl',
    'ReleaseDevice',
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
