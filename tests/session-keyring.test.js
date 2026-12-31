import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, stat } from 'rt:io'
import { keep_session } from '../tools/session/keeper.js'
import {
  KEYRING_SECRET_ENV,
  KEYRING_STDIN_ARG,
  read_env_secret,
  read_secret,
  secret_path,
  unlock_keyring,
  write_secret,
} from '../tools/session/keyring.js'

let counter = 0
const temp_root = async () => {
  const root = `/tmp/dominux-keyring-${Date.now()}-${counter++}`
  await mkdir(root)
  return root
}
const fake_child = (status, stdin = null) => ({
  pid: 4242,
  status: Promise.resolve(status),
  kill: () => {},
  ...(stdin === null ? {} : { stdin }),
})

await test('the keyring secret is written 0600 and removed on read', async () => {
  const root = await temp_root()
  try {
    const path = secret_path(root)
    assert.equal(path, `${root}/keyring-secret`)
    assert.equal(await write_secret(path, 'hunter2'), path)
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    assert.equal(await readFile(path, { encoding: 'utf8' }), 'hunter2')
    assert.equal(await read_secret(path), 'hunter2')
    assert.ok((await stat(path).catch((error) => error)) instanceof Error)
    assert.equal(await read_secret(path), null)
    assert.equal(await read_secret(''), null)
    assert.equal(secret_path(''), '')
  } finally {
    await remove(root, { recursive: true }).catch(() => {})
  }
})

await test('the env secret file is consumed once and removed', async () => {
  const root = await temp_root()
  try {
    const path = await write_secret(secret_path(root), 'hunter2')
    const values = { [KEYRING_SECRET_ENV]: path }
    const read_env = (key) => values[key] ?? null
    assert.equal(await read_env_secret(read_env), 'hunter2')
    assert.ok((await stat(path).catch((error) => error)) instanceof Error)
    assert.equal(await read_env_secret(read_env), null)
    assert.equal(await read_env_secret(() => null), null)
    assert.equal(await read_env_secret(() => ''), null)
  } finally {
    await remove(root, { recursive: true }).catch(() => {})
  }
})

await test('unlock_keyring feeds the password on stdin and reports the daemon status', async () => {
  const calls = []
  const spawn = (program, options) => {
    calls.push({ program, options, input: null })
    return {
      stdin: {
        end: (data) => {
          calls.at(-1).input = data
          return Promise.resolve()
        },
      },
      status: Promise.resolve({ code: 0, success: true, signal: null }),
    }
  }
  assert.equal(await unlock_keyring('hunter2', { XDG_RUNTIME_DIR: '/run/user/1000' }, spawn), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].program, 'gnome-keyring-daemon')
  assert.deepEqual(calls[0].options.args, ['--unlock', '--components=secrets'])
  assert.deepEqual(calls[0].options.env, { XDG_RUNTIME_DIR: '/run/user/1000' })
  assert.equal(calls[0].options.stdin, 'piped')
  assert.equal(calls[0].input, 'hunter2\n')

  assert.equal(await unlock_keyring('', {}, spawn), null)
  assert.equal(calls.length, 1)

  const failed = await unlock_keyring('pw', {}, () => ({
    stdin: { end: () => Promise.resolve() },
    status: Promise.resolve({ code: 1, success: false, signal: null }),
  }))
  assert.ok(failed instanceof Error)
  const broken = await unlock_keyring('pw', {}, () => {
    throw new Error('no daemon')
  })
  assert.ok(broken instanceof Error)

  let killed = false
  const hanging = await unlock_keyring('pw', {}, () => ({
    stdin: { end: () => Promise.resolve() },
    status: new Promise(() => {}),
    kill: () => {
      killed = true
    },
  }), 10)
  assert.ok(hanging instanceof Error)
  assert.ok(hanging.message.includes('timed out'))
  assert.equal(killed, true)
})

await test('the keeper consumes the secret file and streams it to the child stdin', async () => {
  const root = await temp_root()
  try {
    const path = await write_secret(secret_path(root), 'hunter2')
    const calls = []
    const child = fake_child({ code: 0, success: true, signal: null }, {
      end: (data) => {
        calls.push(['stdin', data])
        return Promise.resolve()
      },
    })
    const code = await keep_session(3, {
      user: 'alice',
      secret: path,
      current_uid: async () => 0,
      account: async (name) => ({ name, uid: 1000, gid: 1000 }),
      argv: async () => ['dominux', 'session', '--attach', ':1'],
      open: async () => ({ auth: {}, id: 7, env: [['XDG_SESSION_ID', '42']] }),
      close: async () => {},
      spawn: (program, spec) => {
        calls.push(['spawn', program, spec])
        return child
      },
      watch: () => () => {},
    })
    assert.equal(code, 0)
    const spawned = calls.find((entry) => entry[0] === 'spawn')[2]
    assert.deepEqual(spawned.args, ['session', '--attach', ':1', '--session-child', KEYRING_STDIN_ARG])
    assert.equal(spawned.stdin, 'piped')
    assert.deepEqual(spawned.env, { XDG_SESSION_ID: '42' })
    assert.deepEqual(calls.find((entry) => entry[0] === 'stdin'), ['stdin', 'hunter2\n'])
    assert.ok((await stat(path).catch((error) => error)) instanceof Error)
  } finally {
    await remove(root, { recursive: true }).catch(() => {})
  }
})

await test('a keeper child without an unlock secret keeps inherited stdin', async () => {
  const calls = []
  const child = fake_child({ code: 0, success: true, signal: null })
  const code = await keep_session(3, {
    user: 'alice',
    secret: '',
    current_uid: async () => 0,
    account: async (name) => ({ name, uid: 1000, gid: 1000 }),
    argv: async () => ['dominux', 'session', '--attach', ':1'],
    open: async () => ({ auth: {}, id: 7, env: [] }),
    close: async () => {},
    spawn: (program, spec) => {
      calls.push(spec)
      return child
    },
    watch: () => () => {},
  })
  assert.equal(code, 0)
  assert.equal(calls[0].stdin, 'inherit')
  assert.equal(calls[0].args.includes(KEYRING_STDIN_ARG), false)
  assert.equal(KEYRING_SECRET_ENV in calls[0].env, false)
})
