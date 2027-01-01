// event-wakeups — the remaining server/presentation/subsystem loops wake on
// file/process/X readiness instead of fixed poll intervals or sleep loops.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { create_model } from '../src/greeter/model.js'
import { run_loop } from '../src/greeter/main.js'
import { KEYVAL } from '../src/greeter/keys.js'

const source_of = async (path) => readFile(new URL(path, import.meta.url).pathname, { encoding: 'utf8' })

await test('the greeter loop parks on the X descriptor instead of a 16 ms timer', async () => {
  const main = await source_of('../src/greeter/main.js')
  const surface = await source_of('../src/greeter/surface.js')
  assert.ok(!main.includes('POLL_MS'), 'main has no fixed greeter poll interval')
  assert.ok(!main.includes('sleep(POLL_MS)'), 'main does not sleep between empty pumps')
  assert.ok(main.includes('await surface.wait()'), 'the empty pump waits without a numeric timeout')
  assert.ok(surface.includes('waitAny') && surface.includes('connection.fd'), 'surface waits on the X fd')
})

await test('run_loop waits for an event and then handles the queued keys', async () => {
  const waits = []
  let pumped = 0
  const surface = {
    alive: () => true,
    pump: async () => {
      pumped += 1
      if (pumped === 1) return []
      return [{ type: 'key', keyval: KEYVAL.F10 }, { type: 'key', keyval: KEYVAL.RETURN }]
    },
    wait: async (...args) => {
      waits.push(args)
    },
  }
  const model = create_model({ users: [], sessions: [] })
  const result = await run_loop({
    surface,
    model,
    auth: { verify: async () => ({ ok: true }) },
    draw: async () => null,
  })
  assert.deepEqual(waits, [[]], 'wait is called with no fixed timeout')
  assert.deepEqual(result, { action: 'reboot' })
})

await test('the scale file and VT watcher wake the server loop without timer caps', async () => {
  const serve = await source_of('../src/server/loop/serve.js')
  const scale = await source_of('../src/server/scale.js')
  const vt = await source_of('../src/backend/vt.js')
  const constants = await source_of('../src/server/loop/constants.js')
  assert.ok(scale.includes("from 'rt:io'") && scale.includes('fileSignal'), 'scale watches display.json with inotify')
  assert.ok(!scale.includes('CHECK_MS'), 'scale has no fixed check interval')
  assert.ok(scale.includes('state.scaleWake = source'), 'scale exposes the watch signal')
  assert.ok(serve.includes('state.scaleWake') && serve.includes('wake_signal'), 'serve wakes from both signals')
  assert.ok(serve.includes('pending_wake') && serve.includes('AbortController'), 'a signal change aborts the blocking wait')
  assert.ok(!constants.includes('SCALE_WAIT_MS'), 'the loop no longer caps its wait for the scale check')
  assert.ok(vt.includes('wake_signal: watched?.wake'), 'the VT watcher exposes its file signal')
  assert.ok(vt.includes('watched === null ? options.watch_ms ?? WATCH_MS : 0'), 'a watched VT does not poll at 250 ms')
})

await test('overlay control has no fixed sleep fallback loops', async () => {
  const control = await source_of('../src/overlay/control.js')
  assert.ok(!control.includes("from '../tray/sleep.js'"), 'overlay control does not import sleep')
  assert.ok(!control.includes('sleep(50)'), 'overlay control has no 50 ms polling fallback')
  assert.ok(control.includes('fileSignal') && control.includes('procSignal'), 'overlay waits on file and pid signals')
})
