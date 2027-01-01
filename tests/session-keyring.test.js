import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, stat } from 'rt:io'
import { unix } from 'rt:net'
import { keep_session } from '../tools/session/keeper.js'
import {
  KEYRING_SECRET_ENV,
  KEYRING_STDIN_ARG,
  control_path,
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

const unlock_reply = (result) => {
  const bytes = new Uint8Array(8)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 8, false)
  view.setUint32(4, result, false)
  return bytes
}
const fake_control = (response, calls = []) => {
  let received = false
  return {
    calls,
    open: (options) => {
      calls.push({ open: options })
      return {
        sendmsg: (data) => {
          calls.push({ sent: Uint8Array.from(data) })
          return Promise.resolve(data.length)
        },
        recvmsg: () => {
          calls.push({ recv: true })
          if (received) return Promise.resolve({ data: new Uint8Array(0), fds: [] })
          received = true
          return Promise.resolve({ data: response, fds: [] })
        },
        close: () => {
          calls.push({ closed: true })
          return Promise.resolve()
        },
      }
    },
  }
}

await test('unlock_keyring speaks the gnome-keyring control UNLOCK protocol', async () => {
  const calls = []
  const fake = fake_control(unlock_reply(0), calls)
  assert.equal(await unlock_keyring('hunter2', { XDG_RUNTIME_DIR: '/run/user/1000' }, fake.open), true)
  assert.deepEqual(calls[0], { open: { path: '/run/user/1000/keyring/control' } })
  const packet = calls[1].sent
  assert.equal(packet[0], 0)
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
  assert.equal(view.getUint32(1, false), 19)
  assert.equal(view.getUint32(5, false), 1)
  assert.equal(view.getUint32(9, false), 7)
  assert.equal(new TextDecoder().decode(packet.subarray(13)), 'hunter2')
  assert.equal(calls.at(-1).closed, true)
})

await test('unlock_keyring maps gnome-keyring control results to errors', async () => {
  assert.equal(await unlock_keyring('', {}, () => Promise.reject(new Error('unused'))), null)
  const denied = await unlock_keyring('bad', { XDG_RUNTIME_DIR: '/run' }, fake_control(unlock_reply(1)).open)
  assert.ok(denied instanceof Error && denied.message.includes('rejected'))
  const failed = await unlock_keyring('pw', { XDG_RUNTIME_DIR: '/run' }, fake_control(unlock_reply(2)).open)
  assert.ok(failed instanceof Error)
  const missing = await unlock_keyring('pw', { XDG_RUNTIME_DIR: '/run' }, () =>
    Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' })))
  assert.ok(missing instanceof Error)
  const none = await unlock_keyring('pw', { XDG_RUNTIME_DIR: '/run' }, () => Promise.resolve(null))
  assert.ok(none instanceof Error)
  const no_path = await unlock_keyring('pw', {}, () => Promise.resolve(null))
  assert.ok(no_path instanceof Error)
})

await test('unlock_keyring prefers GNOME_KEYRING_CONTROL and reads split replies', async () => {
  assert.equal(control_path({ GNOME_KEYRING_CONTROL: '/tmp/ctl', XDG_RUNTIME_DIR: '/run' }), '/tmp/ctl/control')
  assert.equal(control_path({ XDG_RUNTIME_DIR: '/run' }), '/run/keyring/control')
  assert.equal(control_path({}), '')
  const calls = []
  const response = unlock_reply(0)
  const open = (options) => {
    calls.push(options)
    let chunk = 0
    return {
      sendmsg: (data) => Promise.resolve(data.length),
      recvmsg: () => {
        const part = response.subarray(chunk * 4, (chunk + 1) * 4)
        chunk += 1
        return Promise.resolve({ data: part, fds: [] })
      },
      close: () => Promise.resolve(),
    }
  }
  assert.equal(await unlock_keyring('pw', { GNOME_KEYRING_CONTROL: '/tmp/ctl' }, open), true)
  assert.deepEqual(calls, [{ path: '/tmp/ctl/control' }])
})

const append_bytes = (current, next) => {
  const out = new Uint8Array(current.length + next.length)
  out.set(current, 0)
  out.set(next, current.length)
  return out
}
const read_control_request = async (socket) => {
  let buffer = new Uint8Array(0)
  for (;;) {
    const chunk = await socket.recvmsg({ timeout: 2000 })
    if (chunk === null || chunk === undefined) return null
    const data = chunk.data instanceof Uint8Array ? chunk.data : new Uint8Array(0)
    if (data.length === 0) return null
    buffer = append_bytes(buffer, data)
    if (buffer.length < 5) continue
    const length = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength).getUint32(1, false)
    if (buffer.length < 1 + length) continue
    return { credential: buffer[0], frame: buffer.subarray(1, 1 + length) }
  }
}

await test('unlock_keyring speaks the control protocol over a real unix socket', async () => {
  const root = await temp_root()
  try {
    const listener = await unix.listen({ path: `${root}/control` })
    const seen = {}
    const serving = (async () => {
      const socket = await listener.accept()
      const request = await read_control_request(socket)
      seen.credential = request.credential
      const view = new DataView(request.frame.buffer, request.frame.byteOffset, request.frame.byteLength)
      seen.length = view.getUint32(0, false)
      seen.op = view.getUint32(4, false)
      seen.size = view.getUint32(8, false)
      seen.password = new TextDecoder().decode(request.frame.subarray(12, 12 + seen.size))
      const reply = new Uint8Array(8)
      const out = new DataView(reply.buffer)
      out.setUint32(0, 8, false)
      out.setUint32(4, seen.password === 'testpass' ? 0 : 1, false)
      await socket.sendmsg(reply)
      await socket.close()
    })()
    const result = await unlock_keyring('testpass', { GNOME_KEYRING_CONTROL: root })
    await serving
    assert.equal(result, true)
    assert.equal(seen.credential, 0)
    assert.equal(seen.length, seen.size + 12)
    assert.equal(seen.op, 1)
    assert.equal(seen.password, 'testpass')
    await listener.close()
  } finally {
    await remove(root, { recursive: true }).catch(() => {})
  }
})

await test('unlock_keyring times out instead of waiting forever on a silent daemon', async () => {
  const root = await temp_root()
  try {
    const listener = await unix.listen({ path: `${root}/control` })
    const accepted = listener.accept()
    const started = Date.now()
    const result = await unlock_keyring('secret', { GNOME_KEYRING_CONTROL: root }, null, 150)
    assert.ok(result instanceof Error)
    assert.match(result.message, /timed out/)
    assert.ok(Date.now() - started < 2000)
    const socket = await accepted
    await socket.close()
    await listener.close()
  } finally {
    await remove(root, { recursive: true }).catch(() => {})
  }
})

await test('unlock_keyring fails promptly when the daemon closes the control socket', async () => {
  const root = await temp_root()
  try {
    const listener = await unix.listen({ path: `${root}/control` })
    const serving = (async () => {
      const socket = await listener.accept()
      await read_control_request(socket)
      await socket.close()
    })()
    const result = await unlock_keyring('pw', { GNOME_KEYRING_CONTROL: root })
    await serving
    assert.ok(result instanceof Error)
    assert.match(result.message, /closed the control socket/)
    await listener.close()
  } finally {
    await remove(root, { recursive: true }).catch(() => {})
  }
})

await test('unlock_keyring succeeds after a rejected password and serves concurrent callers', async () => {
  const root = await temp_root()
  try {
    const listener = await unix.listen({ path: `${root}/control` })
    const seen = []
    const reply = (socket, result) => {
      const bytes = new Uint8Array(8)
      const view = new DataView(bytes.buffer)
      view.setUint32(0, 8, false)
      view.setUint32(4, result, false)
      return socket.sendmsg(bytes).then(() => socket.close())
    }
    const password_of = (frame) => {
      const size = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(8, false)
      return new TextDecoder().decode(frame.subarray(12, 12 + size))
    }
    const serving = (async () => {
      for (let i = 0; i < 3; i += 1) {
        const socket = await listener.accept()
        const request = await read_control_request(socket)
        const password = password_of(request.frame)
        seen.push(password)
        await reply(socket, password === 'right' ? 0 : 1)
      }
    })()
    const denied = await unlock_keyring('wrong', { GNOME_KEYRING_CONTROL: root })
    assert.ok(denied instanceof Error && denied.message.includes('rejected'))
    const [first, second] = await Promise.all([
      unlock_keyring('right', { GNOME_KEYRING_CONTROL: root }),
      unlock_keyring('right', { GNOME_KEYRING_CONTROL: root }),
    ])
    await serving
    assert.equal(first, true)
    assert.equal(second, true)
    assert.deepEqual(seen, ['wrong', 'right', 'right'])
    await listener.close()
  } finally {
    await remove(root, { recursive: true }).catch(() => {})
  }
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
