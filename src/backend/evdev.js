// evdev — /dev/input/event* discovery and translation to input events. Keycodes
// are evdev codes shifted into X keycode space (code + 8).

import { readDir } from 'rt:io'
import { load_shim, cstring, read_bytes } from './shim.js'
import * as S from './structs.js'
import { motion, button, key } from '../server/input.js'
import { evdev_to_xkeycode } from '../server/keymap.js'

const IOC_READ = 2
const IOC_WRITE = 1
const EVIOC = (dir, nr, size) => (((dir << 30) | (size << 16) | (0x45 << 8) | nr) >>> 0)
const EVIOCGNAME = (len) => EVIOC(IOC_READ, 0x06, len)
const EVIOCGBIT = (ev, len) => EVIOC(IOC_READ, 0x20 + ev, len)
const EVIOCGABS = (abs) => EVIOC(IOC_READ, 0x40 + abs, S.INPUT_ABSINFO.size)
const EVIOCGKEY = (len) => EVIOC(IOC_READ, 0x18, len)
const EVIOCGLED = (len) => EVIOC(IOC_READ, 0x19, len)
const EVIOCSLED = (len) => EVIOC(IOC_WRITE, 0x19, len)
const EVIOCGREP = EVIOC(IOC_READ, 0x03, 8)
const EVIOCSREP = EVIOC(IOC_WRITE, 0x03, 8)

const O_RDONLY = 0
const O_NONBLOCK = 0x800
const O_CLOEXEC = 0x80000

const EV_SYN = 0
const EV_KEY = 1
const EV_REL = 2
const EV_ABS = 3
const EV_REP = 20
const SYN_REPORT = 0
const SYN_DROPPED = 3
const REL_X = 0
const REL_Y = 1
const REL_HWHEEL = 6
const REL_WHEEL = 8
const ABS_X = 0
const ABS_Y = 1
const ABS_MT_POSITION_X = 0x35
const ABS_MT_POSITION_Y = 0x36

const KEY_STATE_BYTES = 96
const LED_BYTES = 8

const BUTTONS = new Map([
  [0x110, 1], [0x111, 3], [0x112, 2], [0x113, 8], [0x114, 9], [0x115, 9], [0x116, 8],
])

const WHEEL_BUTTONS = new Map([
  [REL_WHEEL, { positive: 4, negative: 5 }],
  [REL_HWHEEL, { positive: 7, negative: 6 }],
])

const BATCH = 64
const MAX_READS = 16

const scale = (value, minimum, maximum, extent) => {
  if (maximum <= minimum || extent <= 1) return 0
  return Math.round(((value - minimum) * (extent - 1)) / (maximum - minimum))
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

const ioc_bytes = async (shim, fd, request, size) => {
  const ptr = await shim.alloc(size)
  const rc = await shim.ioctl(fd, request, ptr)
  if (rc < 0) {
    await shim.free(ptr)
    return null
  }
  const bytes = await read_bytes(ptr, size)
  await shim.free(ptr)
  return bytes
}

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

const has_bit = (bytes, bit) => (bytes[bit >> 3] & (1 << (bit & 7))) !== 0

const abs_ranges = async (shim, fd) => {
  const bytes = await ioc_bytes(shim, fd, EVIOCGBIT(EV_ABS, 8), 8)
  if (bytes === null) return { x: null, y: null }
  const ax = has_bit(bytes, ABS_X) ? ABS_X : has_bit(bytes, ABS_MT_POSITION_X) ? ABS_MT_POSITION_X : null
  const ay = has_bit(bytes, ABS_Y) ? ABS_Y : has_bit(bytes, ABS_MT_POSITION_Y) ? ABS_MT_POSITION_Y : null
  return {
    x: ax === null ? null : await read_absinfo(shim, fd, ax),
    y: ay === null ? null : await read_absinfo(shim, fd, ay),
    xCode: ax,
    yCode: ay,
  }
}

const read_key_state = async (shim, fd) => {
  const bytes = await ioc_bytes(shim, fd, EVIOCGKEY(KEY_STATE_BYTES), KEY_STATE_BYTES)
  const keys = new Set()
  if (bytes === null) return keys
  for (let code = 0; code < KEY_STATE_BYTES * 8; code++) if (has_bit(bytes, code)) keys.add(code)
  return keys
}

const read_repeat = async (shim, fd) => {
  const bytes = await ioc_bytes(shim, fd, EVIOCGREP, 8)
  if (bytes === null) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { delay: view.getUint32(0, true), period: view.getUint32(4, true) }
}

const read_leds = async (shim, fd) => {
  const bytes = await ioc_bytes(shim, fd, EVIOCGLED(LED_BYTES), LED_BYTES)
  if (bytes === null) return 0
  let mask = 0
  for (let i = 0; i < Math.min(4, bytes.length); i++) mask |= bytes[i] << (i * 8)
  return mask >>> 0
}

const write_leds = async (shim, fd, mask) => {
  const ptr = await shim.alloc(LED_BYTES)
  const bytes = new Uint8Array(LED_BYTES)
  for (let i = 0; i < 4; i++) bytes[i] = (mask >>> (i * 8)) & 0xff
  await shim.write_bytes(ptr, bytes)
  await shim.ioctl(fd, EVIOCSLED(LED_BYTES), ptr)
  await shim.free(ptr)
}

const capabilities = async (shim, fd) => {
  const bytes = await ioc_bytes(shim, fd, EVIOCGBIT(EV_KEY, KEY_STATE_BYTES), KEY_STATE_BYTES)
  if (bytes === null) return { keyboard: false, pointer: false, buttons: 0 }
  const keyboard = [1, 2, 14, 28, 57, 0x71].some((code) => has_bit(bytes, code))
  const buttons = [...BUTTONS.keys()].filter((code) => has_bit(bytes, code)).length
  return { keyboard, pointer: buttons > 0, buttons }
}

const open_device = async (shim, path, width, height) => {
  const fd = await shim.open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC, 0)
  if (fd < 0) return null
  const name_ptr = await shim.alloc(256)
  const named = await shim.ioctl(fd, EVIOCGNAME(256), name_ptr)
  const name = named < 0 ? path : await cstring(name_ptr)
  await shim.free(name_ptr)
  const abs = await abs_ranges(shim, fd)
  const caps = await capabilities(shim, fd)
  const keys = await read_key_state(shim, fd)
  const rep_bits = await ioc_bytes(shim, fd, EVIOCGBIT(EV_REP, 1), 1)
  const rep = rep_bits !== null && (rep_bits[0] & 1) !== 0 ? await read_repeat(shim, fd) : null
  const leds = await read_leds(shim, fd)
  return {
    fd, path, name, abs, caps, keys, rep, leds, applied: false, lastLeds: leds,
    width, height, dx: 0, dy: 0, absX: abs.x?.value ?? 0, absY: abs.y?.value ?? 0, moved: false,
  }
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

const wheel_events = (event, time) => {
  const wheel = WHEEL_BUTTONS.get(event.code)
  const count = Math.min(Math.abs(event.value), 32)
  if (count === 0) return []
  const number = event.value > 0 ? wheel.positive : wheel.negative
  const pair = [{ type: 'button', button: number, pressed: true, time }, { type: 'button', button: number, pressed: false, time }]
  return Array.from({ length: count }, () => pair).flat()
}

const translate = (device, state, event) => {
  const time = event.sec * 1000 + Math.floor(event.usec / 1000)
  if (event.type === EV_REL && event.code === REL_X) device.dx += event.value
  if (event.type === EV_REL && event.code === REL_Y) device.dy += event.value
  if (event.type === EV_REL && WHEEL_BUTTONS.has(event.code)) return wheel_events(event, time)
  if (event.type === EV_ABS && (event.code === ABS_X || event.code === ABS_MT_POSITION_X)) {
    device.absX = event.value
    device.moved = true
    return []
  }
  if (event.type === EV_ABS && (event.code === ABS_Y || event.code === ABS_MT_POSITION_Y)) {
    device.absY = event.value
    device.moved = true
    return []
  }
  if (event.type === EV_KEY && BUTTONS.has(event.code)) {
    return [{ type: 'button', button: BUTTONS.get(event.code), pressed: event.value !== 0, time }]
  }
  if (event.type === EV_KEY && event.code < 0x100) {
    if (event.value === 2) return []
    return [{ type: 'key', keycode: evdev_to_xkeycode(event.code), pressed: event.value !== 0, time }]
  }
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

const apply_device_defaults = (state, device) => {
  if (device.applied) return
  device.applied = true
  if (device.caps.keyboard && device.rep !== null) {
    if (device.rep.delay > 0) state.input.keyboard.repeatDelay = device.rep.delay
    if (device.rep.period > 0) {
      state.input.keyboard.repeatInterval = device.rep.period
      state.input.keyboard.repeatRate = Math.max(1, Math.round(1000 / device.rep.period))
    }
    if (state.input.keyboard.leds === 0) state.input.keyboard.leds = device.leds
  }
  for (const code of device.keys) {
    if (code < 0x100) state.input.keysDown.add(evdev_to_xkeycode(code))
  }
}

const resync = async (shim, device) => {
  const previous = device.keys
  const keys = await read_key_state(shim, device.fd)
  device.keys = keys
  device.dx = 0
  device.dy = 0
  device.moved = false
  if (device.abs.x !== null) {
    const info = await read_absinfo(shim, device.fd, device.abs.xCode)
    if (info !== null) device.absX = info.value
  }
  if (device.abs.y !== null) {
    const info = await read_absinfo(shim, device.fd, device.abs.yCode)
    if (info !== null) device.absY = info.value
  }
  const events = []
  const now = Date.now()
  for (const code of previous) if (!keys.has(code) && code < 0x100) events.push({ type: 'key', keycode: evdev_to_xkeycode(code), pressed: false, time: now })
  for (const code of keys) if (!previous.has(code) && code < 0x100) events.push({ type: 'key', keycode: evdev_to_xkeycode(code), pressed: true, time: now })
  return events
}

const sync_leds = async (shim, state) => {
  const mask = state.input.keyboard.leds
  for (const device of state.input.evdev ?? []) {
    if (!device.caps.keyboard || device.lastLeds === mask) continue
    await write_leds(shim, device.fd, mask)
    device.lastLeds = mask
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
    state.input.evdev = devices
    const events = []
    const emit = (event) => {
      events.push(event)
      feed(state, [event])
    }
    const buffer = await shim.alloc(BATCH * S.INPUT_EVENT.size)
    for (const device of devices) {
      apply_device_defaults(state, device)
      let reads = 0
      while (reads < MAX_READS) {
        const chunk = await read_chunk(shim, device, buffer)
        if (chunk.length === 0) break
        reads += 1
        for (const event of chunk) {
          if (event.type === EV_SYN && event.code === SYN_DROPPED) {
            for (const recovered of await resync(shim, device)) emit(recovered)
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
    await sync_leds(shim, state)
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
