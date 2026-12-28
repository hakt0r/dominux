import { readDir } from 'rt:io'
import { DEFAULT_RUN_DIR } from './plan.js'
import { read_states } from './state.js'
import { discover_devices } from './discovery.js'
import { read_sysfs_devices, read_udev_data } from './udev.js'

export const DEFAULT_LOCK_DIR = '/tmp'
export const DEFAULT_X11_SOCKET_DIR = '/tmp/.X11-unix'

const DISPLAY_LOCK = /^\.X(\d+)-lock$/
const DISPLAY_SOCKET = /^X(\d+)$/
const as_empty = () => []
const the_error = (error) => error

const names_in = async (dir, io) => {
  const list = io.readDir ?? readDir
  const entries = await Promise.resolve().then(() => list(dir)).catch(as_empty)
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => (typeof entry === 'string' ? entry : entry?.name))
    .filter((name) => typeof name === 'string')
}

const numbers_of = (names, pattern) => {
  const out = new Set()
  for (const name of names) {
    const match = pattern.exec(name)
    if (match !== null) out.add(Number(match[1]))
  }
  return [...out].sort((left, right) => left - right)
}

export const probe_locks = async ({ lockDir = DEFAULT_LOCK_DIR, socketDir = DEFAULT_X11_SOCKET_DIR, io = {} } = {}) => {
  const locks = await names_in(lockDir, io)
  const sockets = await names_in(socketDir, io)
  return {
    lockedDisplays: numbers_of(locks, DISPLAY_LOCK),
    usedDisplays: numbers_of(sockets, DISPLAY_SOCKET),
  }
}

const discover_io = async (options, io) => {
  if (options.discover === false) return {}
  const readers = {
    read_udev: options.read_udev ?? ((dir) => read_udev_data(io, dir)),
    read_sysfs: options.read_sysfs ?? (() => read_sysfs_devices(io)),
    read_logind: options.read_logind ?? (async () => null),
  }
  const result = await discover_devices({ seats: {} }, readers).catch(the_error)
  return result instanceof Error || !result.ok ? {} : result.discovered
}

export const probe_seats = async ({
  runDir = DEFAULT_RUN_DIR,
  lockDir = DEFAULT_LOCK_DIR,
  socketDir = DEFAULT_X11_SOCKET_DIR,
  io = {},
  ...options
} = {}) => {
  const states = await read_states(`${runDir}/seats`, io)
  const locks = await probe_locks({ lockDir, socketDir, io })
  const discovered = await discover_io(options, io)
  return {
    usedDisplays: locks.usedDisplays,
    lockedDisplays: locks.lockedDisplays,
    usedVts: [],
    states: states.records,
    discovered,
  }
}
