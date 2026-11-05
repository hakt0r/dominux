// greeter — the sign-in state machine, the key map, the result protocol and the
// card geometry at both preview sizes. No X server and no PAM.

import { test, assert } from 'test:runner'
import { readFile, remove, writeFile } from 'rt:io'
import { load_font } from '../src/bar/font/index.js'
import { KEYVAL, key_event } from '../src/greeter/keys.js'
import {
  MENU_ITEMS,
  apply_key,
  backspace,
  begin_submit,
  create_model,
  current_user,
  finish_submit,
  masked_of,
  submit,
  type_text,
} from '../src/greeter/model.js'
import { greeter_layout, greeter_runs } from '../src/greeter/layout.js'
import { create_greeter_painter } from '../src/greeter/paint.js'
import { run_greeter } from '../src/greeter/main.js'
import {
  action_result,
  console_result,
  login_result,
  poweroff_result,
  protocol_line,
  reboot_result,
  unavailable_result,
} from '../src/greeter/protocol.js'
import { read_cookie, setup_with_auth, socket_of_display, wait_for_socket } from '../src/greeter/surface.js'
import { authority_entry, encode_entry } from '../tools/dm/xauth.js'

const USERS = [
  { name: 'alice', uid: 1000, gid: 1000, home: '/home/alice', shell: '/bin/bash' },
  { name: 'bob', uid: 1001, gid: 1001, home: '/home/bob', shell: '/bin/zsh' },
]
const FONT_URL = new URL('../contrib/bundle/fonts/SauceCodeProNerdFontMono-Regular.ttf', import.meta.url)
const font = load_font(await readFile(FONT_URL.pathname))

const user_model = () => create_model({ users: USERS })

await test('tab and the arrows cycle the human users and clear the password', () => {
  const model = user_model()
  type_text(model, 'secret')
  assert.equal(apply_key(model, { type: 'user', delta: 1 }).changed, true)
  assert.equal(current_user(model).name, 'bob')
  assert.equal(model.password, '')
  apply_key(model, { type: 'move', delta: 1 })
  assert.equal(current_user(model).name, 'alice')
  apply_key(model, { type: 'move', delta: -1 })
  assert.equal(current_user(model).name, 'bob')
  apply_key(model, { type: 'user', delta: -1 })
  assert.equal(current_user(model).name, 'alice')
})

await test('typing appends printable text, masks it and backspace removes one character', () => {
  const model = user_model()
  assert.equal(type_text(model, 'ab\nc'), true)
  assert.equal(model.password, 'abc')
  assert.equal(masked_of(model.password), '\u2022\u2022\u2022')
  assert.equal(backspace(model), true)
  assert.equal(model.password, 'ab')
  assert.equal(backspace(model), true)
  assert.equal(model.password, 'a')
  assert.equal(backspace(model), true)
  assert.equal(backspace(model), false)
  assert.equal(model.password, '')
  assert.equal(type_text(model, '\u0001'), false)
})

await test('submit calls rt:auth with the user, password and dominux service', async () => {
  const calls = []
  const verify = async (request) => {
    calls.push(request)
    return { ok: true }
  }
  const model = user_model()
  type_text(model, 'hunter2')
  const outcome = await submit(model, verify)
  assert.deepEqual(calls, [{ user: 'alice', password: 'hunter2', service: 'dominux' }])
  assert.deepEqual(outcome.result, { action: 'login', user: 'alice', uid: 1000, gid: 1000 })
  assert.equal(model.password, '')
  assert.equal(model.busy, false)
})

await test('a denial shows the PAM name and message and clears the password', async () => {
  const verify = async () => ({ ok: false, name: 'PAM_AUTH_ERR', message: 'Authentication failure' })
  const model = user_model()
  type_text(model, 'wrong')
  const outcome = await submit(model, verify)
  assert.equal(outcome.result, null)
  assert.equal(model.password, '')
  assert.equal(model.busy, false)
  assert.equal(model.tone, 'bad')
  assert.equal(model.message, 'Authentication failure (PAM_AUTH_ERR)')
  assert.equal(masked_of(model.password), '')
})

await test('verification is painted as busy and keys are ignored until the reply', async () => {
  const model = user_model()
  type_text(model, 'secret')
  const payload = begin_submit(model)
  assert.deepEqual(payload.user.name, 'alice')
  assert.equal(payload.password, 'secret')
  assert.equal(model.password, '')
  assert.equal(model.busy, true)
  assert.equal(model.message, 'verifying\u2026')
  assert.equal(apply_key(model, { type: 'char', text: 'x' }).changed, false)
  const outcome = finish_submit(model, { ok: false, name: 'PAM_AUTH_ERR', message: 'Authentication failure' })
  assert.equal(outcome.result, null)
  assert.equal(model.busy, false)
})

await test('a thrown PAM capability is a value, not a crash', async () => {
  const model = user_model()
  type_text(model, 'secret')
  const outcome = await submit(model, async () => {
    throw new Error('no PAM on this system')
  })
  assert.equal(outcome.result, null)
  assert.equal(outcome.error.message, 'no PAM on this system')
  assert.equal(model.tone, 'bad')
  assert.match(model.message, /no PAM on this system/)
})

await test('F10 opens the power menu and Enter chooses reboot or power off', () => {
  const model = user_model()
  assert.equal(apply_key(model, key_event({ keyval: KEYVAL.F10 })).changed, true)
  assert.equal(model.menu, true)
  assert.equal(MENU_ITEMS.length, 2)
  assert.deepEqual(apply_key(model, { type: 'submit' }).action, { action: 'reboot' })
  apply_key(model, { type: 'move', delta: 1 })
  assert.deepEqual(apply_key(model, { type: 'submit' }).action, { action: 'poweroff' })
  apply_key(model, { type: 'escape' })
  assert.equal(model.menu, false)
  assert.deepEqual(apply_key(model, { type: 'escape' }).action, { action: 'console' })
})

await test('the X key map covers printable text, editing, enter, escape and the arrows', () => {
  assert.deepEqual(key_event({ keyval: KEYVAL.RETURN }), { type: 'submit' })
  assert.deepEqual(key_event({ keyval: KEYVAL.KP_ENTER }), { type: 'submit' })
  assert.deepEqual(key_event({ keyval: KEYVAL.TAB }), { type: 'user', delta: 1 })
  assert.deepEqual(key_event({ keyval: KEYVAL.TAB, state: 1 }), { type: 'user', delta: -1 })
  assert.deepEqual(key_event({ keyval: KEYVAL.BACKSPACE }), { type: 'backspace' })
  assert.deepEqual(key_event({ keyval: KEYVAL.ESCAPE }), { type: 'escape' })
  assert.deepEqual(key_event({ keyval: KEYVAL.UP }), { type: 'move', delta: -1 })
  assert.deepEqual(key_event({ keyval: KEYVAL.DOWN }), { type: 'move', delta: 1 })
  assert.deepEqual(key_event({ keyval: 0x61, text: 'a' }), { type: 'char', text: 'a' })
  assert.equal(key_event({ keyval: 0x61, state: 4, text: 'a' }), null)
})

await test('the result protocol is exactly one compact JSON line per action', () => {
  const login = login_result({ user: 'alice', uid: 1000, gid: 1000 })
  assert.equal(protocol_line(login), '{"action":"login","user":"alice","uid":1000,"gid":1000}')
  assert.equal(protocol_line(console_result()), '{"action":"console"}')
  assert.equal(protocol_line(reboot_result()), '{"action":"reboot"}')
  assert.equal(protocol_line(poweroff_result()), '{"action":"poweroff"}')
  assert.equal(protocol_line(unavailable_result()), '{"action":"unavailable"}')
  assert.equal(protocol_line(unavailable_result()).includes('\n'), false)
  assert.equal(action_result('reboot').action, 'reboot')
  assert.equal(action_result('poweroff').action, 'poweroff')
  assert.equal(action_result('console').action, 'console')
})

const clipped = (run, face) => {
  const used = face.width(run.text, run.size)
  if (run.center !== undefined) return Math.round(run.center - used / 2)
  if (run.right !== undefined) return Math.round(run.right - used)
  return Math.round(run.x)
}

await test('the card and every run fit on screen at 1920x1080 @2x and 956x1011 @1x', () => {
  assert.ok(!(font instanceof Error), `load_font failed: ${font.message}`)
  const face = {
    width: (text, size) => font.measure(String(text), size).width,
    draw: () => 0,
  }
  const sizes = [
    { width: 1920, height: 1080, scale: 2 },
    { width: 956, height: 1011, scale: 1 },
    { width: 1920, height: 1080, scale: 3 },
  ]
  for (const { width, height, scale } of sizes) {
    const layout = greeter_layout({ width, height, scale })
    const model = create_model({ users: [{ ...USERS[0], name: 'alexander' }] })
    type_text(model, 'hunter2hunter2')
    model.message = 'Authentication failure (PAM_AUTH_ERR)'
    model.tone = 'bad'
    const inside = (box) => box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height
    assert.ok(inside(layout.card), `card at ${width}x${height}`)
    assert.ok(inside(layout.button), `button at ${width}x${height}`)
    assert.ok(layout.button.x >= layout.card.x)
    assert.ok(layout.button.x + layout.button.width <= layout.card.x + layout.card.width)
    assert.ok(layout.card.y + layout.card.height < layout.footer.y)
    for (const mode of [{ menu: false }, { menu: true }]) {
      const state = { ...model, ...mode }
      const runs = greeter_runs(layout, state)
      for (const run of runs) {
        const x = clipped(run, face)
        const limit = run.limit ?? width
        assert.ok(x >= 0, `${run.id} starts left of the screen at ${width}x${height} @${scale}x`)
        const used = x + face.width(run.text, run.size)
        assert.ok(used <= limit + 1, `${run.id} is clipped at ${width}x${height} @${scale}x`)
        assert.ok(run.y >= 0, `${run.id} starts above the screen`)
        assert.ok(run.y + run.size * 1.3 <= height + 1, `${run.id} ends below the screen`)
      }
      if (mode.menu === true) assert.ok(inside(layout.menu), `menu at ${width}x${height}`)
    }
  }
})

await test('the production painter fills a frame without the X server', () => {
  const painter = create_greeter_painter({ width: 956, height: 1011, scale: 1, face: null })
  const model = create_model({ users: USERS })
  type_text(model, 'secret')
  const frame = painter.paint(model)
  assert.equal(frame.length, 956 * 1011 * 4)
  assert.ok(frame.some((value) => value !== 0), 'the frame is not empty')
})

const fake_surface = (keys) => {
  const calls = { presented: 0, dismissed: 0, closed: 0 }
  const queue = [...keys]
  const surface = {
    width: 956,
    height: 1011,
    scale: 1,
    present: async () => {
      calls.presented += 1
      return true
    },
    pump: async () => (queue.length === 0 ? [] : [queue.shift()]),
    grab: async () => true,
    dismiss: async () => {
      calls.dismissed += 1
    },
    close: async () => {
      calls.closed += 1
    },
  }
  return { surface, calls }
}

const fake_deps = (keys) => {
  const lines = []
  const errors = []
  const { surface, calls } = fake_surface(keys)
  return {
    lines,
    errors,
    calls,
    surface,
    deps: {
      auth: { available: () => true, verify: async () => ({ ok: true }) },
      users_of: async () => USERS,
      assets_of: async () => ({ face: null }),
      surface_of: async () => surface,
      wait_of: async () => true,
      stat_of: () => ({}),
      output: (line) => lines.push(line),
      log: (message) => errors.push(message),
      sleep: async () => {},
      scale: 1,
    },
  }
}

await test('a successful login prints exactly one line and dismisses the window', async () => {
  const { lines, errors, calls, deps } = fake_deps([
    { type: 'key', keyval: 0x61, text: 'a' },
    { type: 'key', keyval: KEYVAL.RETURN },
  ])
  const code = await run_greeter(deps)
  assert.equal(code, 0)
  assert.deepEqual(lines, ['{"action":"login","user":"alice","uid":1000,"gid":1000}'])
  assert.deepEqual(errors, [])
  assert.equal(calls.dismissed, 1)
  assert.equal(calls.closed, 1)
  assert.ok(calls.presented >= 2)
})

await test('escape hands the console back and F10 then Enter reboots', async () => {
  const console_ns = fake_deps([{ type: 'key', keyval: KEYVAL.ESCAPE }])
  assert.equal(await run_greeter(console_ns.deps), 0)
  assert.deepEqual(console_ns.lines, ['{"action":"console"}'])
  assert.equal(console_ns.calls.dismissed, 1)

  const reboot_ns = fake_deps([
    { type: 'key', keyval: KEYVAL.F10 },
    { type: 'key', keyval: KEYVAL.RETURN },
  ])
  assert.equal(await run_greeter(reboot_ns.deps), 0)
  assert.deepEqual(reboot_ns.lines, ['{"action":"reboot"}'])
  assert.equal(reboot_ns.calls.closed, 1)
})

await test('an unavailable rt:auth prints the fallback line and exits 2', async () => {
  const lines = []
  const opened = { count: 0 }
  const code = await run_greeter({
    auth: { available: () => false },
    surface_of: async () => {
      opened.count += 1
    },
    output: (line) => lines.push(line),
    log: () => {},
  })
  assert.equal(code, 2)
  assert.deepEqual(lines, ['{"action":"unavailable"}'])
  assert.equal(opened.count, 0)
})

await test('an Xauthority cookie is selected and framed into the X setup request', async () => {
  const data = new Uint8Array([...Array(16).keys()])
  const path = `/tmp/dominux-greeter-xauth-${Date.now()}-${Math.round(Math.random() * 1e6)}`
  await writeFile(path, encode_entry(authority_entry({ address: 'localhost', display: '1', data })))
  const cookie = await read_cookie(path, ':1')
  assert.equal(cookie.name, 'MIT-MAGIC-COOKIE-1')
  assert.deepEqual([...cookie.data], [...data])
  const packet = setup_with_auth(cookie.name, cookie.data)
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
  assert.equal(packet[0], 0x6c)
  assert.equal(view.getUint16(2, true), 11)
  assert.equal(view.getUint16(6, true), cookie.name.length)
  assert.equal(view.getUint16(8, true), data.length)
  assert.equal(packet.length, 12 + cookie.name.length + 2 + data.length)
  assert.equal(await read_cookie(`${path}.missing`, ':1'), null)
  await remove(path)
})

await test('the display name maps to the local socket and wait_for_socket retries', async () => {
  assert.equal(socket_of_display(':1'), '/tmp/.X11-unix/X1')
  assert.equal(socket_of_display('/tmp/.X11-unix/X7'), '/tmp/.X11-unix/X7')
  assert.equal(socket_of_display('host:1'), null)
  assert.equal(socket_of_display(null), null)

  let reads = 0
  const stat_of = () => {
    reads += 1
    if (reads < 3) throw new Error('missing')
    return { size: 0 }
  }
  let sleeps = 0
  const timer = async () => {
    sleeps += 1
  }
  assert.equal(await wait_for_socket('/tmp/.X11-unix/X1', { attempts: 5, stat_of, sleep: timer }), true)
  assert.equal(reads, 3)
  assert.equal(sleeps, 2)
  const missing = () => {
    throw new Error('missing')
  }
  assert.equal(await wait_for_socket('/nope', { attempts: 2, stat_of: missing, sleep: async () => {} }), false)
})
