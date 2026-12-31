// session-keeper — the privileged session process opens PAM, then runs the
// user session below it; the DM must not drop uid before PAM is opened.

import { assert, test } from 'test:runner'
import { CHILD_FLAG, child_requested, keep_session, session_pam } from '../tools/session/keeper.js'
import { session_spawn_options } from '../tools/dm/graphical.js'
import { empty_session, open_session } from '../tools/session/pam.js'

const fake_child = (status = { code: 0, success: true, signal: null }) => ({
  pid: 4242,
  status: Promise.resolve(status),
  kill: () => {},
})

const keeper_env = () => [
  ['XDG_SESSION_ID', '42'],
  ['XDG_SESSION_CLASS', 'user'],
  ['XDG_RUNTIME_DIR', '/run/user/1000'],
  ['DISPLAY', ':9'],
  ['DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/1000/bus'],
]

const fixture = (overrides = {}) => {
  const calls = []
  const options = {
    user: 'alice',
    current_uid: async () => 0,
    account: async (name) => ({ name, uid: 1000, gid: 1000 }),
    argv: async () => ['dominux', 'session', '--attach', ':1'],
    open: async (display, spec) => {
      calls.push(['open', display, spec])
      return { auth: {}, id: 7, env: keeper_env() }
    },
    close: async (pam) => calls.push(['close', pam.id]),
    spawn: (program, spec) => {
      calls.push(['spawn', program, spec])
      return fake_child()
    },
    watch: () => () => {},
    ...overrides,
  }
  return { options, calls }
}

await test('the keeper opens logind as root and runs the session below the target user', async () => {
  const { options, calls } = fixture()
  const code = await keep_session(3, options)
  assert.equal(code, 0)
  assert.deepEqual(calls.map((entry) => entry[0]), ['open', 'spawn', 'close'])
  assert.deepEqual(calls[0], ['open', 3, { user: 'alice' }])
  assert.equal(calls[1][1], 'dominux')
  assert.deepEqual(calls[1][2].args, ['session', '--attach', ':1', `--${CHILD_FLAG}`])
  assert.equal(calls[1][2].uid, 1000)
  assert.equal(calls[1][2].gid, 1000)
  assert.deepEqual(calls[1][2].env, { XDG_SESSION_ID: '42', XDG_SESSION_CLASS: 'user' })
  assert.deepEqual(
    [calls[1][2].stdin, calls[1][2].stdout, calls[1][2].stderr],
    ['inherit', 'inherit', 'inherit'],
  )
  assert.deepEqual(calls[2], ['close', 7])
})

await test('the keeper returns the session exit code and closes PAM after it', async () => {
  const { options, calls } = fixture({
    spawn: (program, spec) => {
      calls.push(['spawn', program, spec])
      return fake_child({ code: 3, success: false, signal: null })
    },
  })
  assert.equal(await keep_session(3, options), 3)
  assert.equal(calls.at(-1)[0], 'close')
})

await test('the keeper stays out of the way when not root, already the child, or root itself', async () => {
  const cases = [
    { current_uid: async () => 1000 },
    { child: true },
    { account: async (name) => ({ name, uid: 0, gid: 0 }) },
    { user: '' },
  ]
  for (const overrides of cases) {
    const { options, calls } = fixture(overrides)
    assert.equal(await keep_session(3, options), null)
    assert.deepEqual(calls, [])
  }
})

await test('a session that cannot be started is an error value and still closes PAM', async () => {
  const { options, calls } = fixture({
    spawn: () => {
      throw new Error('spawn denied')
    },
  })
  const original = console.error
  const lines = []
  console.error = (line) => lines.push(String(line))
  try {
    assert.equal(await keep_session(3, options), 1)
  } finally {
    console.error = original
  }
  assert.deepEqual(lines, ['spawn denied'])
  assert.deepEqual(calls.map((entry) => entry[0]), ['open', 'close'])
})

await test('an unknown target account is refused instead of running as root', async () => {
  const { options, calls } = fixture({ account: async () => null })
  const original = console.error
  const lines = []
  console.error = (line) => lines.push(String(line))
  try {
    assert.equal(await keep_session(3, options), 1)
  } finally {
    console.error = original
  }
  assert.deepEqual(lines, ['dominux: unknown account alice'])
  assert.deepEqual(calls, [])
})

await test('--session-child is parsed as the child flag', () => {
  assert.equal(CHILD_FLAG, 'session-child')
  assert.equal(child_requested({ sessionChild: true }), true)
  assert.equal(child_requested({}), false)
})

await test('the display manager starts the session as root so it can open PAM', () => {
  const options = session_spawn_options(['dominux', 'session', '--attach', ':1'], { HOME: '/home/alice' })
  assert.deepEqual(options, {
    args: ['session', '--attach', ':1'],
    env: { HOME: '/home/alice' },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  })
  assert.equal('uid' in options, false)
  assert.equal('gid' in options, false)
})

await test('a keeper child skips PAM and starts with an empty session', async () => {
  assert.deepEqual(await open_session(3, { child: true }), empty_session())
  assert.deepEqual(empty_session(), { auth: null, id: null, env: [] })
})

await test('a non-root session skips PAM instead of asking pam_systemd for a session', async () => {
  const opened = []
  const empty = { auth: null, id: null, env: [] }
  const result = await session_pam(3, { user: 'alice' }, {
    current_uid: async () => 1000,
    open: async (display, spec) => {
      opened.push([display, spec])
      return { auth: {}, id: 1, env: [] }
    },
    empty: () => empty,
  })
  assert.equal(result, empty)
  assert.deepEqual(opened, [])
})

await test('a root session opens PAM once with the requested overrides', async () => {
  const opened = []
  const session = { auth: {}, id: 9, env: [['XDG_SESSION_ID', '5']] }
  const result = await session_pam(3, { user: 'alice', child: false }, {
    current_uid: async () => 0,
    open: async (display, spec) => {
      opened.push([display, spec])
      return session
    },
    empty: () => {
      throw new Error('root must not use the empty session')
    },
  })
  assert.equal(result, session)
  assert.deepEqual(opened, [[3, { user: 'alice', child: false }]])
})
