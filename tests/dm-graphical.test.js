// dm-graphical — the attach plan, the greeter protocol, the cookie handoff and
// the greeter → session → greeter loop with fake children.

import { assert, test } from 'test:runner'
import { readFile, remove, stat } from 'rt:io'
import { attach_display, attach_plan, attach_requested, socket_of } from '../tools/session/attach.js'
import { merge_pam_env } from '../tools/session/pam.js'
import { decode_entries } from '../tools/dm/xauth.js'
import { create_cookie, give_cookie } from '../tools/dm/cookie.js'
import { display_of, parse_action, select_mode } from '../tools/dm/actions.js'
import { normalize_state, render_state } from '../tools/dm/units.js'
import { create_live_state, run, STOPPED, stop_live } from '../tools/dm/graphical.js'
import { setup_with_auth } from '../src/greeter/surface.js'
import { create_state } from '../src/server/state.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { parse_xauth } from 'rt:x11/server/protocol/xauth.js'

let counter = 0
const temp_root = () => `/tmp/dominux-graphical-${Date.now()}-${counter++}`

const server = () => ({ pid: 4242, status: Promise.resolve({ code: 0, success: true, signal: null }) })

const fakes = (overrides = {}) => ({
  read_state: async () => ({}),
  mode: async () => 'graphical',
  cookie: async () => '/run/dominux/xauthority-greeter-1',
  prepare_seat: async () => {},
  watch: () => {},
  start_server: async () => server(),
  stop_server: async () => {},
  ask: async () => ({ action: 'poweroff' }),
  account: async (action) => ({
    name: action.user,
    uid: action.uid,
    gid: action.gid,
    home: '/home/x',
    shell: '/bin/sh',
  }),
  give: async ({ path }) => path,
  run_session: async () => ({ code: 0, signal: null }),
  systemctl: async () => {},
  tui: async () => 0,
  prefix: async () => ['dominux'],
  ...overrides,
})

await test('--attach takes its display from the flag, --existing from $DISPLAY', () => {
  assert.equal(attach_display({ flags: { attach: ':3' } }), 3)
  assert.equal(attach_display({ flags: { attach: '3' } }), 3)
  assert.equal(attach_display({ flags: { attach: true }, envDisplay: ':5' }), 5)
  assert.equal(attach_display({ flags: { existing: true }, envDisplay: ':7.0' }), 7)
  assert.equal(attach_display({ flags: {}, envDisplay: ':7' }), null)
  assert.equal(attach_display({ flags: { attach: 'nope' } }), null)
  assert.equal(attach_requested({ attach: ':1' }), true)
  assert.equal(attach_requested({ existing: true }), true)
  assert.equal(attach_requested({}), false)
  assert.equal(socket_of(4), '/tmp/.X11-unix/X4')
})

await test('the attach plan starts no server and releases nothing', () => {
  const plan = attach_plan({
    display: 4,
    profile: { name: 'minimal' },
    wm: 'i3',
    bar: ['bar'],
    apps: [],
    daemons: [],
    theme: [],
  })
  assert.equal(plan.mode, 'attach')
  assert.equal(plan.display, 4)
  assert.equal(plan.profile.name, 'minimal')
  assert.equal(plan.argv, null)
  assert.equal(plan.server, null)
  assert.equal(plan.release, false)
  assert.equal(plan.lock, false)
})

await test('the PAM session env carries XDG_SESSION_ID but not the display keys', () => {
  const merged = merge_pam_env(
    { set: { DISPLAY: ':1', XDG_SEAT: 'seat0' }, unset: [] },
    [['XDG_SESSION_ID', '7'], ['DISPLAY', ':9'], ['XDG_SEAT', 'seat9']],
  )
  assert.equal(merged.set.XDG_SESSION_ID, '7')
  assert.equal(merged.set.DISPLAY, ':1')
  assert.equal(merged.set.XDG_SEAT, 'seat0')
})

await test('the greeter protocol accepts login with a session and validates it', async () => {
  const login = await parse_action('{"action":"login","user":"alice","uid":1000,"gid":1000,"session":"minimal"}\n')
  assert.equal(login.action, 'login')
  assert.equal(login.user, 'alice')
  assert.equal(login.uid, 1000)
  assert.equal(login.session, 'minimal')
  for (const action of ['reboot', 'poweroff', 'unavailable']) {
    assert.equal((await parse_action(`{"action":"${action}"}`)).action, action)
  }
  assert.equal((await parse_action('{"action":"login","user":"alice"}')).session, undefined)
  assert.equal((await parse_action('log line\n{"action":"reboot"}\n')).action, 'reboot')
  assert.equal(
    (await parse_action('{"action":"login","user":"alice","uid":1000,"gid":1000}\n-1\n')).action,
    'login',
  )
  assert.equal(
    (await parse_action('{"action":"login","user":"alice","uid":1000,"gid":1000}\nnot json\n')).user,
    'alice',
  )
  assert.equal(await parse_action('{"action":"console"}'), null)
  assert.equal(await parse_action('{"action":"login"}'), null)
  assert.equal(await parse_action('{"action":"login","user":"alice","session":"../bad"}'), null)
  assert.equal(await parse_action('{"action":"nope"}'), null)
  assert.equal(await parse_action('not json'), null)
  assert.equal(await parse_action(''), null)
})

await test('graphical mode needs DRM and the greeter and errors when unavailable', () => {
  assert.equal(select_mode({ drm: true, greeter: true }), 'graphical')
  assert.equal(select_mode({ drm: true, greeter: false }), 'unavailable')
  assert.equal(select_mode({ drm: false, greeter: true }), 'unavailable')
  assert.equal(select_mode({ drm: false, greeter: false }), 'unavailable')
  assert.equal(select_mode({ flags: { tui: true }, drm: true, greeter: true }), 'tui')
  assert.equal(select_mode({ flags: { graphical: true }, drm: false, greeter: true }), 'graphical')
  assert.equal(select_mode({ flags: { graphical: true }, greeter: false }), 'unavailable')
  assert.equal(select_mode({ state: { graphical: false }, drm: true, greeter: true }), 'tui')
  assert.equal(select_mode({ state: { graphical: true }, greeter: true }), 'graphical')
  assert.equal(select_mode({ state: { graphical: true }, greeter: false }), 'unavailable')
})

await test('the display comes from the flag, the DM state or the default', () => {
  assert.equal(display_of({ display: ':2' }), 2)
  assert.equal(display_of({}, { display: 3 }), 3)
  assert.equal(display_of({}), 1)
  assert.equal(display_of({ display: 'x' }), null)
})

await test('the DM state keeps an explicit graphical choice', () => {
  assert.equal(normalize_state({ graphical: false }).graphical, false)
  assert.equal(normalize_state({ graphical: true }).graphical, true)
  assert.equal(normalize_state({}).graphical, null)
  assert.ok(render_state({ graphical: true }).includes('"graphical": true'))
})

await test('the DM cookie is a 0600 authority file handed to the login user', async () => {
  const root = temp_root()
  const path = await create_cookie({ display: 4, root, host: 'host' })
  assert.ok(!(path instanceof Error), path instanceof Error ? path.message : '')
  const info = await stat(path)
  assert.equal(info.mode & 0o777, 0o600)
  assert.equal((await stat(root)).mode & 0o777, 0o711)
  const entries = decode_entries(await readFile(path))
  assert.equal(entries.length, 1)
  assert.equal(entries[0].number, '4')
  assert.equal(entries[0].name, 'MIT-MAGIC-COOKIE-1')

  const calls = []
  const given = await give_cookie({
    path,
    uid: 1000,
    gid: 1000,
    chown: async (uid, gid, target) => calls.push([uid, gid, target]),
  })
  assert.equal(given, path)
  assert.deepEqual(calls, [[1000, 1000, path]])
  assert.equal((await give_cookie({ path, uid: null, gid: null })) instanceof Error, true)
  assert.equal(
    (await give_cookie({ path, uid: 1, gid: 1, chown: async () => new Error('denied') })) instanceof Error,
    true,
  )
  await remove(root, { recursive: true })
})

await test('a failed authority write is an error, not a path', async () => {
  const root = temp_root()
  const written = await create_cookie({ display: 1, root, write: async () => new Error('no space') })
  assert.equal(written instanceof Error, true)
  await remove(root, { recursive: true })
})

await test('the server accepts the greeter only with the DM cookie', async () => {
  const root = temp_root()
  const path = await create_cookie({ display: 4, root, host: 'host' })
  const entries = parse_xauth(Uint8Array.from(await readFile(path)))
  const state = create_state({ width: 16, height: 8, config: { noauth: false, display: 4 } })
  state.xauthEntries = entries
  const good = create_client(state, 0, 'greeter')
  receive(state, good, setup_with_auth('MIT-MAGIC-COOKIE-1', entries[0].data))
  const accepted = take_output(good)
  assert.equal(accepted.bytes[0], 1, 'the matching cookie gets the setup success')
  const wrong = create_client(state, 0, 'wrong')
  receive(state, wrong, setup_with_auth('MIT-MAGIC-COOKIE-1', new Uint8Array(16)))
  const rejected = take_output(wrong)
  assert.equal(rejected.bytes[0], 0, 'a wrong cookie gets the setup failure')
  assert.equal(wrong.closed, true)
  await remove(root, { recursive: true })
})

await test('login runs the chosen session on the same server and returns to the greeter', async () => {
  const asked = []
  const sessions = []
  const given = []
  const systemctl = []
  const actions = [
    { action: 'login', user: 'alice', uid: 1000, gid: 1000, session: 'minimal' },
    { action: 'login', user: 'alice', uid: 1000, gid: 1000 },
    { action: 'poweroff' },
  ]
  let stopped = 0
  const code = await run(
    {},
    fakes({
      ask: async ({ display, profile }) => {
        asked.push([display, profile])
        return actions.shift()
      },
      give: async ({ path, uid, gid }) => {
        given.push([uid, gid, path])
        return path
      },
      run_session: async (args) => {
        sessions.push(args)
        return { code: 0, signal: null }
      },
      systemctl: async (argv) => systemctl.push(argv),
      stop_server: async () => {
        stopped += 1
      },
      tui: async () => -1,
    }),
  )

  assert.equal(code, 0)
  assert.deepEqual(asked, [[1, 'dominux'], [1, 'dominux'], [1, 'dominux']])
  assert.equal(sessions.length, 2)
  assert.equal(sessions[0].display, 1)
  assert.equal(sessions[0].profile, 'minimal')
  assert.equal(sessions[1].profile, 'dominux')
  assert.equal(sessions[0].user.name, 'alice')
  assert.equal(sessions[0].cookie, '/run/dominux/xauthority-greeter-1')
  assert.deepEqual(given, [
    [1000, 1000, '/run/dominux/xauthority-greeter-1'],
    [1000, 1000, '/run/dominux/xauthority-greeter-1'],
  ])
  assert.deepEqual(systemctl, [['poweroff']])
  assert.equal(stopped, 1)
})

await test('an unavailable greeter stops the server and errors without the TUI', async () => {
  const order = []
  const errors = []
  const original = console.error
  console.error = (line) => errors.push(String(line))
  try {
    const code = await run(
      {},
      fakes({
        ask: async () => null,
        stop_server: async () => order.push('stop'),
        tui: async () => {
          order.push('tui')
          return 7
        },
      }),
    )
    assert.equal(code, 1)
    assert.deepEqual(order, ['stop'])
    assert.ok(errors.some((line) => line.includes('did not return an action')))
    assert.equal(
      await run(
        {},
        fakes({ ask: async () => ({ action: 'unavailable' }), stop_server: async () => {}, tui: async () => 3 }),
      ),
      1,
    )
  } finally {
    console.error = original
  }
})

await test('a server that will not start errors without a TUI fallback', async () => {
  const order = []
  const errors = []
  const original = console.error
  console.error = (line) => errors.push(String(line))
  try {
    const code = await run(
      {},
      fakes({
        start_server: async () => new Error('dominux: the server did not open'),
        stop_server: async () => order.push('stop'),
        tui: async () => {
          order.push('tui')
          return 5
        },
      }),
    )
    assert.equal(code, 1)
    assert.deepEqual(order, [])
    assert.ok(errors.some((line) => line.includes('did not open')))
  } finally {
    console.error = original
  }
})

await test('an unavailable display errors without the TUI and --tui stays explicit', async () => {
  let tui = 0
  const errors = []
  const original = console.error
  console.error = (line) => errors.push(String(line))
  try {
    const code = await run({}, fakes({ mode: async () => 'unavailable', tui: async () => ++tui }))
    assert.equal(code, 1)
    assert.equal(tui, 0)
    assert.ok(errors.some((line) => line.includes('refusing to start the console picker')))
    assert.equal(await run({}, fakes({ mode: async () => 'tui', tui: async () => 4 })), 4)
  } finally {
    console.error = original
  }
})

await test('stopping the live state resolves the wait and kills tracked children', async () => {
  const live = create_live_state()
  const killed = []
  live.children.add({ kill: (signal) => killed.push(signal) })
  stop_live(live)
  assert.equal(live.stopped, true)
  assert.deepEqual(killed, ['SIGTERM'])
  assert.equal(await live.stop.promise, STOPPED)
  stop_live(live)
  assert.equal(killed.length, 1, 'stop_live is idempotent')
})

await test('a stop signal interrupts a waiting greeter loop promptly', async () => {
  let live_ref = null
  const stops = []
  const pending = run(
    {},
    fakes({
      watch: (live) => {
        live_ref = live
        return () => {}
      },
      ask: async () => new Promise(() => {}),
      stop_server: async () => stops.push('stop'),
    }),
  )
  await new Promise((resolve) => setTimeout(resolve, 5))
  stop_live(live_ref)
  assert.equal(await pending, 0)
  assert.deepEqual(stops, ['stop'])
})

await test('reboot and poweroff leave through systemd after the server stops', async () => {
  const order = []
  for (const action of ['reboot', 'poweroff']) {
    const code = await run(
      {},
      fakes({
        ask: async () => ({ action }),
        stop_server: async () => order.push('stop'),
        systemctl: async (argv) => order.push(argv.join(' ')),
      }),
    )
    assert.equal(code, 0)
  }
  assert.deepEqual(order, ['stop', 'reboot', 'stop', 'poweroff'])
})

await test('--dry-run prints the loop and starts nothing', async () => {
  let started = 0
  const code = await run(
    { dryRun: true },
    fakes({
      start_server: async () => {
        started += 1
        return server()
      },
    }),
  )
  assert.equal(code, 0)
  assert.equal(started, 0)
})

await test('--list stays on the console picker even with DRM', async () => {
  const code = await run({ list: true }, fakes({ mode: async () => 'graphical', tui: async () => 4 }))
  assert.equal(code, 4)
})

await test('run disposes the signal watch on every graphical exit', async () => {
  let disposed = 0
  const counting = () => () => {
    disposed += 1
  }
  assert.equal(await run({}, fakes({ watch: counting })), 0)
  assert.equal(disposed, 1, 'the watch is disposed after the loop')
  const failed = await run(
    {},
    fakes({
      watch: counting,
      start_server: async () => new Error('no server'),
      tui: async () => 5,
    }),
  )
  assert.equal(failed, 1)
  assert.equal(disposed, 2, 'the watch is disposed when the server fails to start')
})
