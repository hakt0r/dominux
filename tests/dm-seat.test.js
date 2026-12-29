import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, stat, writeFile } from 'rt:io'
import {
  clear_display_file,
  DEFAULT_RUN_DIR,
  pam_tty_of,
  prepare_seat_dir,
  SEAT_DIR_MODE,
  seat_descriptor,
  seat_environment,
  seat_paths,
} from '../tools/dm/seat.js'
import { render_dm_unit } from '../tools/dm/units.js'
import { session_environment } from '../tools/dm/greeter.js'
import {
  cookie_path,
  create_cookie,
  create_login_cookies,
  remove_login_cookies,
  rotate_login_cookies,
} from '../tools/dm/cookie.js'
import { decode_entries, dedicated_path } from '../tools/dm/xauth.js'
import { fresh_login_cycle, run, session_argv, session_launch } from '../tools/dm/graphical.js'
import {
  clear_session_lock,
  display_of_lock,
  is_session_lock_file,
  list_session_locks,
  parse_session_lock,
  read_session_lock,
  serialize_session_lock,
  session_lock_path,
  validate_session_lock,
  write_session_lock,
} from '../src/seat/session-lock.js'
import { session_runtime, session_socket } from '../tools/session/runtime.js'
import { merge_pam_env } from '../tools/session/pam.js'

let counter = 0
const roots = []

const temp_root = async () => {
  const root = `/tmp/dominux-dm-seat-${Date.now()}-${counter++}`
  await mkdir(root)
  roots.push(root)
  return root
}

const cleanup = async () => {
  for (const root of roots.splice(0)) await remove(root, { recursive: true }).catch(() => {})
}

const user = (overrides = {}) => ({
  name: 'alice',
  uid: 1000,
  gid: 1000,
  home: '/home/alice',
  shell: '/bin/bash',
  ...overrides,
})

await test('a seat descriptor derives display, VT, session id and per-seat paths', () => {
  const seat1 = seat_descriptor({
    flags: { seat: 'seat1', display: ':2', vt: 2, vtMode: 'seat', session: 'minimal' },
  })
  assert.equal(seat1.id, 'seat1')
  assert.equal(seat1.display, 2)
  assert.equal(seat1.vt, 2)
  assert.equal(seat1.vtMode, 'seat')
  assert.equal(seat1.profile, 'minimal')
  assert.equal(seat1.sessionId, 'minimal-seat1-2')
  assert.equal(seat1.seatDir, `${DEFAULT_RUN_DIR}/seats/seat1`)
  assert.equal(seat1.authDir, `${DEFAULT_RUN_DIR}/seats/seat1/auth`)
  assert.equal(seat1.displayFile, `${DEFAULT_RUN_DIR}/seats/seat1/display.json`)
  assert.equal(seat1.log, `${DEFAULT_RUN_DIR}/seats/seat1/dm-server.log`)
  assert.equal(seat1.stateFile, `${DEFAULT_RUN_DIR}/seats/seat1.json`)
  assert.equal(seat1.cookieRootPrefix, `${DEFAULT_RUN_DIR}/seats/seat1/auth/root-`)
  assert.ok(!seat1.displayFile.includes('seat0'))
  assert.equal(pam_tty_of(seat1), '/dev/tty2')

  const defaults = seat_descriptor({})
  assert.equal(defaults.id, 'seat0')
  assert.equal(defaults.display, 1)
  assert.equal(defaults.vt, 1)
  assert.equal(defaults.vtMode, 'handover')
  assert.equal(defaults.profile, 'dominux')

  const headless = seat_descriptor({ flags: { seat: 'headless', vtMode: 'none', display: 4 } })
  assert.equal(headless.vt, null)
  assert.equal(pam_tty_of(headless), '')
  assert.equal(seat_environment(headless).XDG_VTNR, undefined)
  assert.equal(seat_environment(seat1).XDG_SEAT, 'seat1')
  assert.equal(seat_environment(seat1).XDG_VTNR, '2')
  assert.equal(seat_environment(seat1).DOMINUX_DISPLAY, seat1.displayFile)

  const from_state = seat_descriptor({ state: { seat: 'seat7', display: 3, vt: 5, vtMode: 'seat' } })
  assert.equal(from_state.id, 'seat7')
  assert.equal(from_state.display, 3)
  assert.equal(from_state.vt, 5)
  assert.deepEqual(seat_paths('seat7', '/run/test').authDir, '/run/test/seats/seat7/auth')
})

await test('the DM unit parameterizes TTY and keeps the tty1 default', () => {
  const legacy = render_dm_unit('/opt/dominux/current')
  assert.ok(legacy.includes('TTYPath=/dev/tty1'))
  assert.ok(legacy.includes('Conflicts=getty@tty1.service'))
  const seat2 = render_dm_unit('/opt/dominux/current', { tty: 'tty2' })
  assert.ok(seat2.includes('TTYPath=/dev/tty2'))
  assert.ok(seat2.includes('Conflicts=getty@tty2.service'))
  assert.ok(!seat2.includes('tty1'))
})

await test('session_environment carries seat, VT and display hints and preserves PAM-owned values', () => {
  const seat = seat_descriptor({ flags: { seat: 'seat1', display: 2, vt: 2, vtMode: 'seat', session: 'minimal' } })
  const env = session_environment(user(), 2, seat.cookieUserPrefix + 'abc', seat)
  assert.equal(env.XDG_SEAT, 'seat1')
  assert.equal(env.XDG_VTNR, '2')
  assert.equal(env.DOMINUX_PAM_TTY, '/dev/tty2')
  assert.equal(env.DOMINUX_DISPLAY, seat.displayFile)
  assert.equal(env.DOMINUX_SESSION_ID, 'minimal-seat1-2')
  assert.equal(env.DOMINUX_VT_MODE, 'seat')
  assert.equal(env.XAUTHORITY, `${seat.cookieUserPrefix}abc`)
  assert.equal(env.HOME, '/home/alice')
  assert.equal(env.SHELL, '/bin/bash')

  const merged = merge_pam_env(
    { set: { DISPLAY: ':2', XDG_SEAT: 'seat1', XDG_VTNR: '2' }, unset: [] },
    [['XDG_SESSION_ID', '8'], ['DISPLAY', ':9'], ['XDG_SEAT', 'seat9'], ['XDG_VTNR', '9']],
  )
  assert.equal(merged.set.XDG_SESSION_ID, '8')
  assert.equal(merged.set.DISPLAY, ':2')
  assert.equal(merged.set.XDG_SEAT, 'seat1')
  assert.equal(merged.set.XDG_VTNR, '2')
})

await test('dedicated user authority paths live under the seat auth directory', () => {
  const path = dedicated_path('alice', 'abc', '/run/dominux/seats/seat1/auth')
  assert.equal(path, '/run/dominux/seats/seat1/auth/xauthority-alice-abc')
  assert.equal(dedicated_path('alice', 'abc'), '/run/dominux/xauthority-alice-abc')
})

await test('login cookies use a fresh root file and user copy per login and rotate cleanly', async () => {
  const root = await temp_root()
  const authDir = `${root}/seats/seat1/auth`
  const chowns = []
  const first = await create_login_cookies({
    display: 2,
    authDir,
    host: 'host',
    uid: 1000,
    gid: 1000,
    chown: async (uid, gid, path) => {
      chowns.push([uid, gid, path])
      return path
    },
  })
  assert.ok(!(first instanceof Error), first instanceof Error ? first.message : '')
  assert.ok(first.root.startsWith(`${authDir}/root-`))
  assert.ok(first.user.startsWith(`${authDir}/user-`))
  assert.notEqual(first.root, first.user)
  assert.equal((await stat(authDir)).mode & 0o777, 0o711)
  assert.equal((await stat(first.root)).mode & 0o777, 0o600)
  assert.equal((await stat(first.user)).mode & 0o777, 0o600)
  assert.deepEqual(chowns, [[1000, 1000, first.user]])
  const root_entries = decode_entries(await readFile(first.root))
  const user_entries = decode_entries(await readFile(first.user))
  assert.equal(root_entries.length, 1)
  assert.equal(root_entries[0].number, '2')
  assert.equal(root_entries[0].name, 'MIT-MAGIC-COOKIE-1')
  assert.deepEqual([...root_entries[0].data], [...user_entries[0].data])

  const rotated = await rotate_login_cookies({
    previous: first,
    display: 2,
    authDir,
    host: 'host',
    nonce: 'new-login',
  })
  assert.ok(!(rotated instanceof Error))
  assert.equal(rotated.root, `${authDir}/root-new-login`)
  assert.equal(rotated.user, `${authDir}/user-new-login`)
  assert.notEqual(rotated.root, first.root)
  assert.equal(await readFile(first.root).catch(() => null), null)
  assert.equal(await readFile(first.user).catch(() => null), null)
  const second_entries = decode_entries(await readFile(rotated.root))
  assert.notDeepEqual([...second_entries[0].data], [...root_entries[0].data])

  const removed = await remove_login_cookies(rotated)
  assert.ok(removed.ok)
  assert.equal(await readFile(rotated.root).catch(() => null), null)
  assert.equal((await remove_login_cookies(rotated)).ok, true)
  await cleanup()
})

await test('create_cookie can write a root-prefixed cookie under the seat auth directory', async () => {
  const root = await temp_root()
  const authDir = `${root}/seats/seat2/auth`
  const path = await create_cookie({ display: 3, root: authDir, host: 'host', stem: 'root', nonce: 'abc' })
  assert.ok(!(path instanceof Error))
  assert.equal(path, `${authDir}/root-abc`)
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const entries = decode_entries(await readFile(path))
  assert.equal(entries[0].number, '3')
  assert.equal(cookie_path(4, authDir, { stem: 'user', nonce: 'xyz' }), `${authDir}/user-xyz`)
  await cleanup()
})

await test('fresh_login_cycle starts a fresh cookie and server for every login', async () => {
  const seat = seat_descriptor({ flags: { seat: 'seat1', display: 2, vt: 2, vtMode: 'seat', session: 'dominux' } })
  const calls = []
  let count = 0
  const live = { stopped: false, children: new Set() }
  const io = {
    account: async (action) => user({ name: action.user }),
    login_cookies: async ({ seat: descriptor, user: account }) => {
      count += 1
      const cookies = {
        root: `${descriptor.authDir}/root-${count}-login`,
        user: `${descriptor.authDir}/user-${count}-login`,
      }
      calls.push(['login', count, cookies.root, cookies.user, account.name])
      return cookies
    },
    start_server: async (args) => {
      calls.push(['start', args.seat.id, args.display, args.cookie])
      return { pid: 500 + count }
    },
    stop_server: async ({ server }) => {
      calls.push(['stop', server.pid])
    },
    run_session: async (args) => {
      calls.push(['session', args.seat.id, args.display, args.cookie, args.profile])
      return { code: 0, signal: null }
    },
    cleanup_cookies: async ({ cookies }) => {
      calls.push(['cleanup', cookies.root, cookies.user])
    },
  }
  const action = { action: 'login', user: 'alice' }
  const first = await fresh_login_cycle({ io, seat, state: {}, profile: 'dominux', live, prefix: ['dominux'], action })
  const second = await fresh_login_cycle({ io, seat, state: {}, profile: 'dominux', live, prefix: ['dominux'], action })
  assert.deepEqual(first, { code: 0, signal: null })
  assert.deepEqual(second, { code: 0, signal: null })
  assert.equal(count, 2)
  assert.notEqual(calls[1][2], calls[5][2])
  assert.deepEqual(calls, [
    ['login', 1, `${seat.authDir}/root-1-login`, `${seat.authDir}/user-1-login`, 'alice'],
    ['start', 'seat1', 2, `${seat.authDir}/root-1-login`],
    ['session', 'seat1', 2, `${seat.authDir}/user-1-login`, 'dominux'],
    ['stop', 501],
    ['cleanup', `${seat.authDir}/root-1-login`, `${seat.authDir}/user-1-login`],
    ['login', 2, `${seat.authDir}/root-2-login`, `${seat.authDir}/user-2-login`, 'alice'],
    ['start', 'seat1', 2, `${seat.authDir}/root-2-login`],
    ['session', 'seat1', 2, `${seat.authDir}/user-2-login`, 'dominux'],
    ['stop', 502],
    ['cleanup', `${seat.authDir}/root-2-login`, `${seat.authDir}/user-2-login`],
  ])

  const launch = session_launch({
    prefix: ['dominux'],
    seat,
    profile: 'dominux',
    user: user(),
    cookie: `${seat.authDir}/user-1-login`,
  })
  assert.deepEqual(launch.argv, [
    'dominux',
    'session',
    '--attach',
    ':2',
    '--session',
    'dominux',
    '--user',
    'alice',
    '--seat',
    'seat1',
  ])
  assert.equal(launch.env.XDG_SEAT, 'seat1')
  assert.equal(launch.env.XDG_VTNR, '2')
  assert.equal(session_argv(['dominux'], 2, 'dominux', 'alice', seat).at(-2), '--seat')
})

await test('the graphical DM passes the seat descriptor to cookie, server, greeter and session', async () => {
  const seen = []
  const actions = [
    { action: 'login', user: 'alice' },
    { action: 'poweroff' },
  ]
  const server = () => ({ pid: 4242, status: Promise.resolve({ code: 0, success: true, signal: null }) })
  const code = await run({ seat: 'seat1', display: ':2', vt: 2, vtMode: 'seat', session: 'minimal' }, {
    read_state: async () => ({}),
    mode: async () => 'graphical',
    cookie: async (options) => {
      seen.push(['cookie', options])
      return `${options.root}/root-test`
    },
    prepare_seat: async () => {},
    watch: () => {},
    start_server: async (args) => {
      seen.push(['start', args.display, args.cookie, args.seat.id, args.seat.vt, args.seat.log])
      return server()
    },
    stop_server: async () => {
      seen.push(['stop'])
    },
    ask: async (args) => {
      seen.push(['ask', args.display, args.cookie, args.seat.id, args.seat.vt])
      return actions.shift()
    },
    account: async (action) => user({ name: action.user }),
    give: async (args) => {
      seen.push(['give', args.path, args.seat])
      return args.path
    },
    run_session: async (args) => {
      seen.push(['session', args.display, args.cookie, args.seat.id, args.profile])
      return { code: 0, signal: null }
    },
    systemctl: async () => {},
    tui: async () => -1,
    prefix: async () => ['dominux'],
  })
  assert.equal(code, 0)
  assert.deepEqual(seen[0], ['cookie', {
    display: 2,
    seat: 'seat1',
    root: '/run/dominux/seats/seat1/auth',
    stem: 'root',
  }])
  assert.deepEqual(seen[1], [
    'start',
    2,
    '/run/dominux/seats/seat1/auth/root-test',
    'seat1',
    2,
    '/run/dominux/seats/seat1/dm-server.log',
  ])
  assert.equal(seen[2][0], 'ask')
  assert.equal(seen[2][3], 'seat1')
  assert.equal(seen[2][4], 2)
  assert.deepEqual(seen[3], ['give', '/run/dominux/seats/seat1/auth/root-test', 'seat1'])
  assert.deepEqual(seen[4], ['session', 2, '/run/dominux/seats/seat1/auth/root-test', 'seat1', 'minimal'])
  assert.ok(seen.some((entry) => entry[0] === 'stop'))
})

await test('the seat directory is sticky-writable and stale display files are cleared per login', async () => {
  const root = await temp_root()
  const seat = seat_descriptor({ flags: { seat: 'seat1', display: 1 }, runDir: root })
  assert.equal(await prepare_seat_dir(seat), seat.seatDir)
  assert.equal((await stat(seat.seatDir)).mode & 0o7777, SEAT_DIR_MODE)
  await writeFile(seat.displayFile, '{}\n')
  await writeFile(`${seat.displayFile}.tmp`, '{}\n')
  assert.equal(await clear_display_file(seat), seat.displayFile)
  assert.equal(await readFile(seat.displayFile).catch(() => null), null)
  assert.equal(await readFile(`${seat.displayFile}.tmp`).catch(() => null), null)
  await cleanup()
})

await test('per-display session locks are separate, valid and clearable', async () => {
  const root = await temp_root()
  const display1 = session_lock_path(root, 1)
  const display2 = session_lock_path(root, 2)
  assert.notEqual(display1, display2)
  assert.equal(display_of_lock(`${root}/session-2.lock`), 2)
  assert.equal(is_session_lock_file('session-2.lock'), true)
  assert.equal(is_session_lock_file('session.lock'), false)

  const record = {
    pid: 1234,
    display: 2,
    session: 'dominux',
    seat: 'seat1',
    version: '1.0',
    pids: [1235],
    startedAt: '2025-01-01T00:00:00Z',
  }
  const serialized = serialize_session_lock(record)
  assert.ok(serialized.ok)
  assert.ok(serialized.text.endsWith('\n'))
  assert.equal(parse_session_lock(serialized.text).lock.seat, 'seat1')
  assert.equal(parse_session_lock('{bad').ok, false)
  assert.equal(validate_session_lock({ pid: 0, display: -1, session: '', seat: 'bad id' }).ok, false)
  assert.equal(validate_session_lock(record).ok, true)

  const written = await write_session_lock(display2, record)
  assert.ok(written.ok)
  const read = await read_session_lock(display2)
  assert.ok(read.ok)
  assert.deepEqual(read.lock, record)
  await write_session_lock(display1, { ...record, display: 1, pid: 2234, session: 'minimal' })
  const locks = await list_session_locks(root)
  assert.deepEqual(locks.map((entry) => entry.display), [1, 2])
  assert.deepEqual(locks.map((entry) => entry.path), [display1, display2])

  const invalid = await write_session_lock(display1, { ...record, display: 1, pid: 0 })
  assert.equal(invalid.ok, false)
  await clear_session_lock(display1)
  assert.equal((await read_session_lock(display1)).ok, false)
  assert.deepEqual((await list_session_locks(root)).map((entry) => entry.display), [2])
  await cleanup()
})

await test('session runtime paths include the seat when one is named', () => {
  assert.equal(session_runtime('/state/runtime', 'dominux', 7), '/state/runtime/dominux-7')
  assert.equal(session_runtime('/state/runtime', 'dominux', 7, 'seat1'), '/state/runtime/dominux-seat1-7')
  assert.notEqual(
    session_runtime('/state/runtime', 'dominux', 7, 'seat0'),
    session_runtime('/state/runtime', 'dominux', 7, 'seat1'),
  )
  assert.equal(session_socket('/state/runtime/dominux-seat1-7'), '/state/runtime/dominux-seat1-7/i3/ipc-socket')
})
