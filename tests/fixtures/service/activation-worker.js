import { env } from 'rt:io'
import { exit, onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { notify as systemd_notify } from 'rt:systemd'
import { create_worker_activation } from '../../../src/service/activation.js'
import * as sock from '../../../src/backend/sock.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const notify_socket = env('NOTIFY_SOCKET')
const send_notify = (state) => Promise.resolve().then(() => systemd_notify(state)).catch(() => null)

const env_map = {}
for (
  const key of [
    'DOMINUX_ACTIVATION',
    'DOMINUX_LISTEN_FDS',
    'DOMINUX_LISTEN_NAMES',
    'LISTEN_PID',
    'LISTEN_FDS',
    'LISTEN_FDNAMES',
    'DOMINUX_RUNTIME_DIR',
  ]
) {
  const value = env(key)
  if (value !== null) env_map[key] = value
}

const activation = await create_worker_activation(env_map)
const socket_name = env('FIXTURE_SOCKET') ?? 'echo'
let listen_fd = null
if (activation.source !== 'none') {
  try {
    listen_fd = activation.listen(socket_name)
  } catch (error) {
    console.error(`fixture: ${error.message}`)
    exit(error.exitCode ?? 2)
  }
}
console.log(`fixture-activation source=${activation.source} fd=${listen_fd ?? 'none'}`)

const term = onSignal(SIG.SIGTERM)
const intr = onSignal(SIG.SIGINT)
let stopping = false
const stop_effect = effect(() => {
  if (term.value > 0 || intr.value > 0) stopping = true
})

if (notify_socket !== null) {
  await send_notify({ ready: true })
  const status = env('FIXTURE_STATUS')
  if (status !== null) await send_notify({ status })
}
const watchdog_ms = Number(env('FIXTURE_WATCHDOG_MS') ?? 0)
if (notify_socket !== null && watchdog_ms > 0) {
  setInterval(() => {
    send_notify({ watchdog: true })
  }, watchdog_ms)
}

const clients = new Map()

const pump_clients = async () => {
  for (const fd of [...clients.keys()]) {
    const ready = await sock.poll_ready(fd, sock.POLLIN, 0)
    if (ready !== true) continue
    const chunk = await sock.recv_chunk(fd, 4096)
    if (chunk === null) continue
    if (chunk instanceof Error || chunk.eof) {
      clients.delete(fd)
      await sock.close(fd)
      continue
    }
    await sock.send_all(fd, chunk.bytes)
  }
}

const accept_clients = async () => {
  if (listen_fd === null) return
  for (;;) {
    const fd = await sock.accept_unix(listen_fd)
    if (fd === null || fd instanceof Error) return
    clients.set(fd, true)
  }
}

console.log('fixture-ready')
while (!stopping) {
  if (listen_fd !== null) {
    const readable = await sock.poll_ready(listen_fd, sock.POLLIN, 0)
    if (readable === true) await accept_clients()
    await pump_clients()
  }
  await sleep(15)
}

if (notify_socket !== null) await send_notify({ stopping: true })
for (const fd of clients.keys()) await sock.close(fd)
if (listen_fd !== null) await sock.close(listen_fd)
stop_effect()
term.dispose?.()
intr.dispose?.()
console.error('fixture-stopped')
exit(0)
