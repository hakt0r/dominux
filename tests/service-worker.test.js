import { assert, test } from 'test:runner'
import { Command, execPath } from 'rt:process'
import { run_worker, worker_exit_code } from '../src/service/worker.js'

const CLI_ENTRY = new URL('../tools/dominux.js', import.meta.url).pathname

const worker_env = (extra = {}) => ({
  DOMINUX_RUNTIME_DIR: '/tmp/dominux-worker-run',
  DOMINUX_SERVICE_STATE_DIR: '/tmp/dominux-worker-state',
  DOMINUX_SERVICE: 'dbus',
  DOMINUX_SCOPE: 'session',
  ...extra,
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

await test('a worker stub reports ready, waits for the stop signal and exits 0', async () => {
  const notifications = []
  let trigger_stop = null
  const running = run_worker('dbus', {
    env: worker_env(),
    notify: (state) => notifications.push(state),
    install_signals: (stop) => {
      trigger_stop = stop
      return () => {}
    },
  })
  const deadline = Date.now() + 2000
  while (notifications.length === 0 && Date.now() < deadline) await sleep(5)
  assert.deepEqual(notifications[0], { ready: true })
  trigger_stop()
  assert.equal(await running, 0)
  assert.ok(notifications.some((state) => state.stopping === true))
})

await test('worker bootstrap rejects missing names, unknown workers and missing runtime env', async () => {
  const missing_name = await run_worker('', { env: worker_env(), install_signals: () => () => {} })
  assert.equal(missing_name, 2)
  const unknown = await run_worker('ghost', { env: worker_env(), install_signals: () => () => {} })
  assert.equal(unknown, 2)
  const no_runtime = await run_worker('dbus', {
    env: { DOMINUX_SERVICE_STATE_DIR: '/tmp/x' },
    install_signals: () => () => {},
  })
  assert.equal(no_runtime, 2)
})

await test('worker failures map to exit codes 1, 2 and 75', () => {
  assert.equal(worker_exit_code(new Error('broken')), 1)
  assert.equal(worker_exit_code(Object.assign(new Error('bad'), { exitCode: 2 })), 2)
  assert.equal(worker_exit_code(Object.assign(new Error('busy'), { exitCode: 75 })), 75)
})

await test('service exec runs a real worker process and handles SIGTERM with exit 0', async () => {
  const child = new Command(execPath(), {
    args: ['run', CLI_ENTRY, 'service', 'exec', 'dbus'],
    env: worker_env(),
    stdout: { encoding: 'utf8' },
    stderr: { encoding: 'utf8' },
    stdin: 'null',
  }).spawn()
  await sleep(800)
  child.kill('SIGTERM')
  const status = await child.status
  assert.equal(status.code, 0)
  assert.equal(status.signal, null)
})

await test('service exec with an unknown worker exits 2', async () => {
  const result = await new Command(execPath(), {
    args: ['run', CLI_ENTRY, 'service', 'exec', 'ghost'],
    env: worker_env(),
    stdout: { encoding: 'utf8' },
    stderr: { encoding: 'utf8' },
    stdin: 'null',
  }).output()
  assert.equal(result.code, 2)
  assert.ok(result.stderr.includes('unknown service worker ghost'))
})
