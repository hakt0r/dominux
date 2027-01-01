import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { waitAny } from 'rt:os'
import { create_loop } from '../src/mesh/loop.js'

const source_of = (path) => readFile(new URL(path, import.meta.url).pathname, { encoding: 'utf8' })

await test('core transports, daemons and loops carry no fixed polling timers or sleeps', async () => {
  const forbidden = {
    '../src/service/log.js': ['setTimeout', 'PUMP_RETRY_MS'],
    '../src/service/readiness.js': ['probe_interval', 'poll_timer'],
    '../src/service/supervisor.js': ['READY_POLL_MS', 'probe_interval'],
    '../src/mesh/loop.js': ['setInterval', 'setTimeout'],
    '../src/mesh/source-x.js': ['setInterval', 'setTimeout'],
    '../src/mesh/mdns.js': ['setInterval', 'setTimeout'],
    '../src/mesh/memory-pair.js': ['setTimeout', 'sleep_ms'],
    '../src/mesh/control.js': ['WAIT_MS', 'const delay'],
    '../src/mesh/transport.js': ['WAIT_MS', 'const delay', 'wait_settled'],
    '../src/audio/service/loop.js': ['DEFAULT_POLL_MS', 'poll_ms', 'setTimeout'],
    '../src/audio/service.js': ['DEFAULT_POLL_MS'],
    '../src/audio/control.js': ['SOCK_POLL_MS'],
    '../src/audio/hotplug.js': ['timeSignal', 'setInterval'],
    '../src/audio/service/control_socket.js': ['delay(', 'setTimeout'],
    '../src/audio/time.js': ['sleep', 'delay'],
    '../src/bt/service.js': ['sleep(', 'sleep(2)'],
    '../src/bt/profiles/native.js': ['sleep('],
    '../src/tray/ipc/connection.js': ['WAIT_MS', 'PUMP_TIMEOUT_MS', 'sleep'],
    '../src/dbus/bus-core.js': ['IDLE_WAIT_MS'],
    '../src/dbusd/loop.js': ['interval_ms'],
    '../src/dbusd/main.js': ['DOMINUX_DBUS_POLL_MS'],
    '../src/dbusd/activator.js': ['Math.min(10'],
  }
  for (const [path, needles] of Object.entries(forbidden)) {
    const text = await source_of(path)
    for (const needle of needles) assert.ok(!text.includes(needle), `${path} still contains ${needle}`)
  }
})

await test('core readiness paths use event sources instead of polling helpers', async () => {
  const expectations = {
    '../src/mesh/readiness.js': ["from 'rt:os'", 'waitAny', 'wait_event'],
    '../src/mesh/source-x.js': ['wait_connection'],
    '../src/audio/hotplug.js': ['create_uevent_listener', 'waitAny'],
    '../src/audio/service/loop.js': ['waitAny', 'next_deadline'],
    '../src/audio/service/control_socket.js': ['Promise.allSettled'],
    '../src/bt/backend.js': ['waitAny', 'wait('],
    '../src/bt/service.js': ['transport.wait'],
    '../src/dbusd/loop.js': ['waitAny', 'wait_activity'],
    '../src/dbusd/loopback.js': ['wait_activity'],
    '../src/dbusd/wait.js': ['waitAny'],
    '../src/service/supervisor-support.js': ['fileSignal'],
    '../src/service/dbus-probe.js': ['NameOwnerChanged', 'watch_name'],
  }
  for (const [path, needles] of Object.entries(expectations)) {
    const text = await source_of(path)
    for (const needle of needles) assert.ok(text.includes(needle), `${path} does not use ${needle}`)
  }
})

await test('mesh loop ticks only on readiness and stops without a timer race', async () => {
  let ticks = 0
  let wake = null
  const loop = create_loop({
    task: () => {
      ticks += 1
      return { ok: true }
    },
    wait: (signal) =>
      new Promise((resolve) => {
        if (signal?.aborted === true) {
          resolve('aborted')
          return
        }
        wake = () => resolve('ready')
        signal?.addEventListener('abort', () => resolve('aborted'), { once: true })
      }),
  })
  loop.start()
  for (let turn = 0; turn < 20 && wake === null; turn += 1) await Promise.resolve()
  assert.equal(ticks, 1)
  await waitAny([], { timeout: 10 })
  assert.equal(ticks, 1, 'an idle loop does not tick on a timer')
  assert.ok(typeof wake === 'function')
  wake()
  for (let turn = 0; turn < 20 && ticks < 2; turn += 1) await Promise.resolve()
  assert.equal(ticks, 2)
  await loop.stop()
  assert.equal(loop.status().running, false)
})
