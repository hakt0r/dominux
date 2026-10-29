// evdev — /dev/input/event* discovery and translation to input events. Keycodes
// are evdev codes shifted into X keycode space (code + 8).

import { readDir } from 'rt:io'
import { load_shim, cstring, read_bytes } from './shim.js'
import * as S from './structs.js'
import { motion, button, key } from '../server/input.js'

const IOC_READ = 2
const EVIOC = (nr, size) => (((IOC_READ << 30) | (size << 16) | (0x45 << 8) | nr) >>> 0)
const EVIOCGNAME = (len) => EVIOC(0x06, len)
const EVIOCGBIT = (ev, len) => EVIOC(0x20 + ev, len)
const EVIOCGABS = (abs) => EVIOC(0x40 + abs, S.INPUT_ABSINFO.size)

const O_RDONLY = 0
const O_NONBLOCK = 0x800
const O_CLOEXEC = 0x80000

const EV_SYN = 0
const EV_KEY = 1
const EV_REL = 2
const EV_ABS = 3
const SYN_REPORT = 0
const SYN_DROPPED = 3
const REL_X = 0
const REL_Y = 1
const REL_HWHEEL = 6
const REL_WHEEL = 8
const ABS_X = 0
const ABS_Y = 1

const BUTTONS = new Map([
  [0x110, 1], [0x111, 3], [0x112, 2], [0x113, 8], [0x114, 9], [0x14a, 1],
])

const WHEEL_BUTTONS = new Map([[REL_WHEEL, [4, 5]], [REL_HWHEEL, [6, 7]]])

const BATCH = 64
const MAX_READS = 16

const scale = (value, minimum, maximum, extent) => {
  if (maximum <= minimum || extent <= 1) return 0
  return Math.round(((value - minimum) * (extent - 1)) / (maximum - minimum))
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

const read_absinfo = async (shim, fd, code) => {
  const ptr = await shim.alloc(S.INPUT_ABSINFO.size)
  const rc = await shim.ioctl(fd, EVIOCGABS(code), ptr)
  if (rc < 0) {
    await shim.free(ptr)
    return null
  }
  const info = await S.read_absinfo(ptr)
  await shim.free(ptr)
  return info
}

const abs_ranges = async (shim, fd) => {
  const bits = await shim.alloc(8)
  const rc = await shim.ioctl(fd, EVIOCGBIT(EV_ABS, 8), bits)
  if (rc < 0) {
    await shim.free(bits)
    return { x: null, y: null }
  }
  const bytes = await read_bytes(bits, 8)
  await shim.free(bits)
  const has_x = (bytes[ABS_X >> 3] & (1 << (ABS_X & 7))) !== 0
  const has_y = (bytes[ABS_Y >> 3] & (1 << (ABS_Y & 7))) !== 0
  return {
    x: has_x ? await read_absinfo(shim, fd, ABS_X) : null,
    y: has_y ? await read_absinfo(shim, fd, ABS_Y) : null,
  }
}

const open_device = async (shim, path, width, height) => {
  const fd = await shim.open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC, 0)
  if (fd < 0) return null
  const name_ptr = await shim.alloc(256)
  const named = await shim.ioctl(fd, EVIOCGNAME(256), name_ptr)
  const name = named < 0 ? path : await cstring(name_ptr)
  await shim.free(name_ptr)
  const abs = await abs_ranges(shim, fd)
  return { fd, path, name, abs, width, height, dx: 0, dy: 0, absX: 0, absY: 0, moved: false }
}

const no_devices = () => []

const event_files = async () => {
  const entries = await Promise.resolve().then(() => readDir('/dev/input')).catch(no_devices)
  return entries
    .filter((entry) => /^event\d+$/.test(entry.name))
    .map((entry) => entry.path ?? `/dev/input/${entry.name}`)
}

const read_chunk = async (shim, device, buffer) => {
  const got = await shim.read(device.fd, buffer, BATCH * S.INPUT_EVENT.size)
  if (got <= 0) return []
  const bytes = await read_bytes(buffer, got)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = Math.floor(got / S.INPUT_EVENT.size)
  return Array.from({ length: count }, (_, i) => S.input_event_at(view, i * S.INPUT_EVENT.size))
}

const motion_event = (device, state, time) => {
  if (device.moved === false && device.dx === 0 && device.dy === 0) return null
  if (device.abs.x !== null && device.abs.y !== null && device.moved) {
    const x = scale(device.absX, device.abs.x.minimum, device.abs.x.maximum, device.width)
    const y = scale(device.absY, device.abs.y.minimum, device.abs.y.maximum, device.height)
    device.moved = false
    return { type: 'motion', x: clamp(x, 0, device.width - 1), y: clamp(y, 0, device.height - 1), time }
  }
  const x = clamp(state.input.pointer.x + device.dx, 0, device.width - 1)
  const y = clamp(state.input.pointer.y + device.dy, 0, device.height - 1)
  device.dx = 0
  device.dy = 0
  return { type: 'motion', x, y, time }
}

const translate = (device, state, event) => {
  const time = event.sec * 1000 + Math.floor(event.usec / 1000)
  if (event.type === EV_REL && event.code === REL_X) device.dx += event.value
  if (event.type === EV_REL && event.code === REL_Y) device.dy += event.value
  if (event.type === EV_REL && WHEEL_BUTTONS.has(event.code)) {
    const [up, down] = WHEEL_BUTTONS.get(event.code)
    const number = event.value > 0 ? up : down
    return [{ type: 'button', button: number, pressed: true, time }, { type: 'button', button: number, pressed: false, time }]
  }
  if (event.type === EV_ABS && event.code === ABS_X) {
    device.absX = event.value
    device.moved = true
    return []
  }
  if (event.type === EV_ABS && event.code === ABS_Y) {
    device.absY = event.value
    device.moved = true
    return []
  }
  if (event.type === EV_KEY && BUTTONS.has(event.code)) {
    return [{ type: 'button', button: BUTTONS.get(event.code), pressed: event.value !== 0, time }]
  }
  if (event.type === EV_KEY) return [{ type: 'key', keycode: event.code + 8, pressed: event.value !== 0, time }]
  return []
}

const feed = (state, events) => {
  for (const event of events) {
    state.time = event.time
    if (event.type === 'motion') motion(state, event.x, event.y)
    if (event.type === 'button') button(state, event.button, event.pressed)
    if (event.type === 'key') key(state, event.keycode, event.pressed)
  }
}

export const open_input = async ({ screenWidth = 1280, screenHeight = 800 } = {}) => {
  const shim = await load_shim()
  const devices = []
  for (const path of await event_files()) {
    const device = await open_device(shim, path, screenWidth, screenHeight)
    if (device !== null) devices.push(device)
  }
  const drain = async (state) => {
    const events = []
    const emit = (event) => {
      events.push(event)
      feed(state, [event])
    }
    const buffer = await shim.alloc(BATCH * S.INPUT_EVENT.size)
    for (const device of devices) {
      let reads = 0
      while (reads < MAX_READS) {
        const chunk = await read_chunk(shim, device, buffer)
        if (chunk.length === 0) break
        reads += 1
        for (const event of chunk) {
          if (event.type === EV_SYN && event.code === SYN_DROPPED) {
            device.dx = 0
            device.dy = 0
            device.moved = false
            continue
          }
          if (event.type === EV_SYN && event.code === SYN_REPORT) {
            const moved = motion_event(device, state, event.sec * 1000 + Math.floor(event.usec / 1000))
            if (moved !== null) emit(moved)
            continue
          }
          for (const translated of translate(device, state, event)) emit(translated)
        }
      }
    }
    await shim.free(buffer)
    return events
  }
  const close = async () => {
    for (const device of devices) await shim.close(device.fd)
  }
  return {
    fds: devices.map((device) => ({ fd: device.fd, kind: 'input', name: device.name, path: device.path })),
    devices,
    drain,
    close,
  }
}
