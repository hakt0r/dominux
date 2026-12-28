import { assert, test } from 'test:runner'
import { Command, execPath } from 'rt:process'
import { chmod, mkdir, readFile, remove, stat, writeFile } from 'rt:io'
import 'rt:ffi'
import { connect } from '../src/dbus/bus.js'
import { close as close_fd } from '../src/backend/sock.js'
import { pump } from '../src/service/log.js'

export const CLI_ENTRY = new URL('../tools/dominux.js', import.meta.url).pathname
export const SHIM = new URL('../native/libdominux.so', import.meta.url).pathname
export const BUS_URL = new URL('../src/dbus/bus.js', import.meta.url).href
export const EXE_MODULES = `${execPath().replace(/\/[^/]*$/, '')}/modules`
export const FULL_MODULES = await stat(EXE_MODULES).catch(() => null) === null ? {} : { JSREX_MODULES: EXE_MODULES }
export const GUID_PATTERN = /[0-9a-f]{32}/
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const temp_dir = (label) => `/tmp/dom-dbusd-real-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
export const skip = (name, why) => test.skip(`${name} (skipped: ${why})`, () => {})

export const run = async (name, args, options = {}) => {
  try {
    return await new Command(name, {
      args,
      stdout: { encoding: 'utf8' },
      stderr: { encoding: 'utf8' },
      stdin: 'null',
      ...options,
    }).output()
  } catch (error) {
    return { code: 127, stdout: '', stderr: error.message }
  }
}

export const has_tool = async (name) => (await run(name, ['--help'])).code !== 127
export const start_worker = (root) =>
  new Command(execPath(), {
    args: ['run', CLI_ENTRY, 'service', 'exec', 'dbus'],
    env: {
      ...FULL_MODULES,
      DOMINUX_RUNTIME_DIR: root,
      DOMINUX_SERVICE_STATE_DIR: `${root}/state`,
      DOMINUX_SERVICE: 'dbus',
      DOMINUX_SCOPE: 'session',
      DOMINUX_SHIM: SHIM,
      DOMINUX_DBUS_SOCKET: `${root}/bus`,
      DOMINUX_DBUS_SERVICE_DIRS: `${root}/services`,
      DOMINUX_DBUS_POLL_MS: '5',
    },
    stdout: { encoding: 'utf8' },
    stderr: { encoding: 'utf8' },
    stdin: 'null',
  }).spawn()

export const wait_path = async (path, timeout_ms) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    const info = await stat(path).catch(() => null)
    if (info !== null) return true
    await sleep(10)
  }
  return false
}

export const until = async (predicate, timeout_ms = 3000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await sleep(25)
  }
  return await predicate()
}

export const with_worker = async (label, body, prepare = null) => {
  const root = temp_dir(label)
  let child = null
  try {
    await mkdir(root)
    await mkdir(`${root}/services`)
    if (prepare !== null) await prepare(root)
    child = start_worker(root)
    const socket = `${root}/bus`
    const ready = await wait_path(socket, 3000)
    if (!ready) {
      const status = await Promise.race([child.status, sleep(50).then(() => null)])
      const stderr = child.stderr === null ? '' : await Promise.race([child.stderr.text(), sleep(50).then(() => '')])
      throw new Error(`worker did not bind its socket (status ${JSON.stringify(status)}, stderr ${stderr})`)
    }
    const result = await body({ root, socket, address: `unix:path=${socket}`, child })
    child.kill('SIGTERM')
    const finished = await child.status
    child = null
    assert.equal(finished.code, 0)
    assert.equal(finished.signal, null)
    assert.equal(await stat(socket).catch(() => null), null)
    return result
  } finally {
    if (child !== null) {
      await Promise.resolve().then(() => child.kill('SIGKILL')).catch(() => {})
      await child.status.catch(() => {})
    }
    await remove(root, { recursive: true })
  }
}

export const tool_help = await Promise.all(
  ['dbus-send', 'gdbus', 'busctl', 'dbus-monitor', 'pkg-config', 'cc', 'gcc'].map(async (
    name,
  ) => [name, await has_tool(name)]),
)
export const present = Object.fromEntries(tool_help)
export const libdbus = present['pkg-config'] ? (await run('pkg-config', ['--exists', 'dbus-1'])).code === 0 : false

export const compiler = present.cc ? 'cc' : present.gcc ? 'gcc' : null
