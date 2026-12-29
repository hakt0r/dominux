import { assert, test } from 'test:runner'
import {
  fd_token,
  get_seat_property,
  get_session_property,
  LOGIND_SERVICE,
  LOGIND_SESSION,
  may_take_control,
  may_take_device,
  parse_pause_device,
  parse_resume_device,
  parse_take_device,
  pause_decision,
  PAUSE_DEVICE,
  read_seat,
  read_session,
  resolve_fd_token,
  resume_decision,
  RESUME_DEVICE,
  take_device,
  watch_device_signals,
} from '../src/seat/logind.js'
import { fake_bus, SEAT_PATH, seat_props, SESSION_PATH, session_props } from './seat-logind-helpers.js'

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
  const numeric = await read_session(bus, '598')
  assert.ok(numeric.ok)
  assert.equal(numeric.session.id, '_3598')
  assert.equal(
    bus.calls.filter((call) => call.member === 'get_property').at(-1).path,
    '/org/freedesktop/login1/session/_3598',
  )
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
    ok: true,
    action: 'release',
    release: true,
    close: false,
    wait: true,
  })
  assert.deepEqual(pause_decision({ major: 13, minor: 64, type: 'force' }), {
    ok: true,
    action: 'release',
    release: true,
    close: false,
    wait: false,
  })
  assert.deepEqual(pause_decision({ major: 13, minor: 64, type: 'gone' }), {
    ok: true,
    action: 'close',
    release: false,
    close: true,
    wait: false,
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
