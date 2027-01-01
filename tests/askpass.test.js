// askpass — the ask file parser, the prompt state machine and datagram framing.

import { assert, test } from 'test:runner'
import { remove } from 'rt:io'
import { unix } from 'rt:net'
import {
  apply_key,
  create_askpass,
  create_prompt,
  frame_answer,
  parse_ask_file,
  send_answer,
  unix_address,
} from '../src/backend/askpass.js'

const FILE = [
  'Message=Authentication is required to unlock the disk',
  'Socket=/run/systemd/ask-password/sck.abc',
  'PID=42',
  'Id=disk-unlock',
  '',
].join('\n')

await test('an ask file yields its four fields', () => {
  assert.deepEqual(parse_ask_file(FILE), {
    message: 'Authentication is required to unlock the disk',
    socket: '/run/systemd/ask-password/sck.abc',
    pid: 42,
    id: 'disk-unlock',
  })
})

await test('a file without a Socket is unusable', () => {
  assert.equal(parse_ask_file('Message=hi\nPID=1\n'), null)
  assert.equal(parse_ask_file(''), null)
})

await test('the answer is one newline-terminated line', () => {
  assert.equal(frame_answer('hunter2'), 'hunter2\n')
  assert.equal(frame_answer(''), '\n')
  assert.equal(frame_answer('two\r\nlines'), 'twolines\n', 'a newline cannot break the framing')
})

await test('typing, masking and backspace are a small state machine', () => {
  const prompt = create_prompt({ message: 'Password:', socket: '/s' })
  prompt.type('abc')
  assert.equal(prompt.value, 'abc')
  assert.equal(prompt.masked, '***')
  prompt.backspace()
  assert.equal(prompt.value, 'ab')
  assert.equal(prompt.masked, '**')
  assert.equal(prompt.done, null)
})

await test('submit keeps the value and cancel clears it', () => {
  const submitted = create_prompt({}).type('secret').submit()
  assert.equal(submitted.done, 'submit')
  assert.equal(submitted.answer(), 'secret\n')
  const cancelled = create_prompt({}).type('secret').cancel()
  assert.equal(cancelled.done, 'cancel')
  assert.equal(cancelled.value, '')
  assert.equal(cancelled.answer(), '\n')
})

await test('keys map to characters, backspace, enter and escape', () => {
  const prompt = create_prompt({})
  apply_key(prompt, { keycode: 38, pressed: true })
  apply_key(prompt, { keycode: 38, pressed: true, shift: true })
  apply_key(prompt, { keycode: 22, pressed: true })
  assert.equal(prompt.value, 'a', 'shift changes the level, backspace removes the last character')
  apply_key(prompt, { keycode: 38, pressed: false })
  assert.equal(prompt.value, 'a', 'a release never types')
  apply_key(prompt, { keycode: 36, pressed: true })
  assert.equal(prompt.done, 'submit')
  const escaped = create_prompt({})
  apply_key(escaped, { keycode: 9, pressed: true })
  assert.equal(escaped.done, 'cancel')
})

await test('German letters, dead keys and the euro sign type into the prompt', () => {
  const prompt = create_prompt({})
  apply_key(prompt, { keycode: 21, pressed: true, keyval: 0xfe51, text: '' })
  assert.equal(prompt.value, '', 'a pending dead key types nothing')
  apply_key(prompt, { keycode: 38, pressed: true, state: 0, keyval: 0x61, text: 'á' })
  apply_key(prompt, { keycode: 26, pressed: true, state: 0x80, keyval: 0x20ac, text: '€' })
  apply_key(prompt, { keycode: 48, pressed: true, state: 0, keyval: 0xe4, text: 'ä' })
  assert.equal(prompt.value, 'á€ä')
  apply_key(prompt, { keycode: 47, pressed: true, state: 0, keyval: 0xf6, text: 'ö' })
  apply_key(prompt, { keycode: 20, pressed: true, state: 0, keyval: 0xdf, text: 'ß' })
  assert.equal(prompt.value, 'á€äöß')
})

await test('the sockaddr_un carries AF_UNIX and a NUL-terminated path', () => {
  const address = unix_address('/run/systemd/sock')
  const view = new DataView(address.buffer, address.byteOffset, address.byteLength)
  assert.equal(view.getUint16(0, true), 1, 'AF_UNIX')
  assert.equal(address.length, 2 + '/run/systemd/sock'.length + 1)
  const text = new TextDecoder().decode(address.subarray(2, address.length - 1))
  assert.equal(text, '/run/systemd/sock')
  assert.equal(address[address.length - 1], 0, 'the path is NUL-terminated')
})

const fake_io = (text, { reachable = {} } = {}) => {
  const calls = { read: 0, removed: [], sent: [] }
  return {
    calls,
    io: {
      read_dir: async () => {
        calls.read += 1
        return [{ name: 'ask.abc' }]
      },
      read_file: async () => text,
      stat_file: async (path) => (path in reachable ? reachable[path] : {}),
      remove_file: async (file) => calls.removed.push(file),
      send: async (socket, payload) => {
        calls.sent.push([socket, payload])
        return payload.length
      },
      log: () => {},
    },
  }
}

await test('a poll raises the prompt and Enter sends the framed answer', async () => {
  const { calls, io } = fake_io(FILE)
  const askpass = create_askpass({ dir: '/ask', now: () => 0, ...io })
  await askpass.poll(0)
  assert.equal(askpass.active, true)
  assert.equal(askpass.message, 'Authentication is required to unlock the disk')
  askpass.handle_key({ keycode: 38, pressed: true })
  assert.equal(askpass.masked, '*')
  assert.equal(askpass.handle_key({ keycode: 36, pressed: true }), true)
  assert.equal(askpass.active, false)
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(calls.sent, [['/run/systemd/ask-password/sck.abc', 'a\n']])
  assert.deepEqual(calls.removed, ['/ask/ask.abc'])
})

await test('Escape sends an empty line and removes the ask file', async () => {
  const { calls, io } = fake_io(FILE)
  const askpass = create_askpass({ dir: '/ask', now: () => 0, ...io })
  await askpass.poll(0)
  askpass.handle_key({ keycode: 38, pressed: true })
  askpass.handle_key({ keycode: 9, pressed: true })
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(calls.sent, [['/run/systemd/ask-password/sck.abc', '\n']])
  assert.deepEqual(calls.removed, ['/ask/ask.abc'])
})

await test('a missing socket is logged once and the prompt is dropped', async () => {
  const messages = []
  const { io } = fake_io(FILE)
  io.stat_file = async () => null
  io.log = (message) => messages.push(message)
  const askpass = create_askpass({ dir: '/ask', now: () => 0, ...io })
  await askpass.poll(0)
  assert.equal(askpass.active, false)
  assert.equal(messages.length, 1)
  assert.match(messages[0], /is missing/)
})

const fake_dgram = (options = {}) => {
  const calls = []
  const decoder = new TextDecoder()
  const dgram = {
    bind: async (address) => {
      calls.push(['bind', address])
      if (options.bind_error) throw options.bind_error
      return {
        send: async (data, to) => {
          calls.push(['send', decoder.decode(data), to])
          if (options.send_error) throw options.send_error
          return options.sent ?? data.length
        },
        close: async () => calls.push(['close']),
      }
    },
  }
  return { dgram, calls }
}

await test('the answer is sent through rt:net unix datagrams', async () => {
  const { dgram, calls } = fake_dgram()
  const written = await send_answer('/run/systemd/ask-password/sck', 'secret\n', { dgram })
  assert.equal(written, 7)
  assert.equal(calls.length, 3)
  assert.equal(calls[0][0], 'bind')
  assert.match(calls[0][1].abstract, /^dominux-askpass-/)
  assert.deepEqual(calls[1], ['send', 'secret\n', { path: '/run/systemd/ask-password/sck' }])
  assert.deepEqual(calls[2], ['close'])
})

await test('a real unix datagram receiver gets the framed answer', async () => {
  const path = `/tmp/dom-askpass-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  const receiver = await unix.dgram.bind({ path }, { mode: 0o600 }).catch((error) => error)
  assert.ok(!(receiver instanceof Error), receiver?.message)
  try {
    assert.equal(await send_answer(path, 'secret\n'), 7)
    const message = await receiver.recv({ timeout: 1000 })
    assert.ok(message !== null && !(message instanceof Error), message?.message)
    assert.equal(new TextDecoder().decode(message.data), 'secret\n')
  } finally {
    if (!(receiver instanceof Error)) await receiver.close().catch(() => {})
    await remove(path).catch(() => {})
  }
})

await test('datagram send failures keep ask-password error shapes', async () => {
  const missing = await send_answer('', 'x', { dgram: fake_dgram().dgram })
  assert.ok(missing instanceof Error)
  assert.match(missing.message, /socket is missing/)

  const bind_error = Object.assign(new Error('bind failed'), { code: 'EADDRINUSE' })
  const no_socket = await send_answer('/sck', 'x', { dgram: fake_dgram({ bind_error }).dgram })
  assert.ok(no_socket instanceof Error)
  assert.match(no_socket.message, /socket\(AF_UNIX\) failed/)

  const short = await send_answer('/sck', 'answer\n', { dgram: fake_dgram({ sent: 2 }).dgram })
  assert.ok(short instanceof Error)
  assert.match(short.message, /send failed with 2/)

  const absent = await send_answer('/sck', 'x', {
    dgram: fake_dgram({ send_error: Object.assign(new Error('missing'), { code: 'ENOENT' }) }).dgram,
  })
  assert.ok(absent instanceof Error)
  assert.match(absent.message, /connect\(AF_UNIX\) failed/)

  const refused = await send_answer('/sck', 'x', {
    dgram: fake_dgram({ send_error: Object.assign(new Error('refused'), { errno: 111 }) }).dgram,
  })
  assert.ok(refused instanceof Error)
  assert.match(refused.message, /connect\(AF_UNIX\) failed/)

  const other = await send_answer('/sck', 'x', {
    dgram: fake_dgram({ send_error: Object.assign(new Error('invalid'), { errno: 22 }) }).dgram,
  })
  assert.ok(other instanceof Error)
  assert.match(other.message, /send failed with -1/)
})
