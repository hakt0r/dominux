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
import { run } from '../tools/dm/graphical.js'

let counter = 0
const temp_root = () => `/tmp/dominux-graphical-${Date.now()}-${counter++}`

const server = () => ({ pid: 4242, status: Promise.resolve({ code: 0, success: true, signal: null }) })

const fakes = (overrides = {}) => ({
  read_state: async () => ({}),
  mode: async () => 'graphical',
  cookie: async () => '/run/dominux/xauthority-greeter-1',
  watch: () => {},
  start_server: async () => server(),
  stop_server: async () => {},
  ask: async () => ({ action: 'console' }),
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

await test('the greeter protocol accepts every documented action', async () => {
  const login = await parse_action('{"action":"login","user":"alice","uid":1000,"gid":1000}\n')
  assert.equal(login.action, 'login')
  assert.equal(login.user, 'alice')
  assert.equal(login.uid, 1000)
  for (const action of ['console', 'reboot', 'poweroff', 'unavailable']) {
    assert.equal((await parse_action(`{"action":"${action}"}`)).action, action)
  }
  assert.equal((await parse_action('log line\n{"action":"reboot"}\n')).action, 'reboot')
  assert.equal(await parse_action('{"action":"login"}'), null)
  assert.equal(await parse_action('{"action":"nope"}'), null)
  assert.equal(await parse_action('not json'), null)
  assert.equal(await parse_action(''), null)
})

await test('graphical mode needs DRM and the greeter unless it is forced', () => {
  assert.equal(select_mode({ drm: true, greeter: true }), 'graphical')
  assert.equal(select_mode({ drm: true, greeter: false }), 'tui')
  assert.equal(select_mode({ drm: false, greeter: true }), 'tui')
  assert.equal(select_mode({ drm: false, greeter: false }), 'tui')
  assert.equal(select_mode({ flags: { tui: true }, drm: true, greeter: true }), 'tui')
  assert.equal(select_mode({ flags: { graphical: true }, drm: false, greeter: true }), 'graphical')
  assert.equal(select_mode({ flags: { graphical: true }, greeter: false }), 'tui')
  assert.equal(select_mode({ state: { graphical: false }, drm: true, greeter: true }), 'tui')
  assert.equal(select_mode({ state: { graphical: true }, greeter: true }), 'graphical')
  assert.equal(select_mode({ state: { graphical: true }, greeter: false }), 'tui')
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

await test('login runs the session on the same server and returns to the greeter', async () => {
  const asked = []
  const sessions = []
  const given = []
  const systemctl = []
  const actions = [
    { action: 'login', user: 'alice', uid: 1000, gid: 1000 },
    { action: 'login', user: 'alice', uid: 1000, gid: 1000 },
    { action: 'console' },
  ]
  let stopped = 0
  const code = await run(
    {},
    fakes({
      ask: async ({ display }) => {
        asked.push(display)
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
  assert.deepEqual(asked, [1, 1, 1])
  assert.equal(sessions.length, 2)
  assert.equal(sessions[0].display, 1)
  assert.equal(sessions[0].profile, 'dominux')
  assert.equal(sessions[0].user.name, 'alice')
  assert.equal(sessions[0].cookie, '/run/dominux/xauthority-greeter-1')
  assert.deepEqual(given, [
    [1000, 1000, '/run/dominux/xauthority-greeter-1'],
    [1000, 1000, '/run/dominux/xauthority-greeter-1'],
  ])
  assert.deepEqual(systemctl, [['isolate', 'multi-user.target']])
  assert.equal(stopped, 1)
})

await test('an unavailable greeter stops the server and falls back to the TUI', async () => {
  const order = []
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
  assert.equal(code, 7)
  assert.deepEqual(order, ['stop', 'tui'])
  assert.equal(
    await run(
      {},
      fakes({
        ask: async () => ({ action: 'unavailable' }),
        stop_server: async () => {},
        tui: async () => 3,
      }),
    ),
    3,
  )
})

await test('a server that will not start falls back without a stop', async () => {
  const order = []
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
  assert.equal(code, 5)
  assert.deepEqual(order, ['tui'])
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
  assert.equal(failed, 5)
  assert.equal(disposed, 2, 'the watch is disposed when the server fails to start')
})
