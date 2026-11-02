// evdev — /dev/input/event* discovery, ioctl probing and the drain loop. Pure
// event translation lives in evdev_events.js.

import { readDir } from 'rt:io'
import { load_shim, read_bytes } from './shim.js'
import * as S from './structs.js'
import { motion, button, key } from '../server/input.js'
import {
  ABS_MT_POSITION_X,
  ABS_MT_POSITION_Y,
  ABS_MT_TRACKING_ID,
  ABS_X,
  ABS_Y,
  EV_ABS,
  EV_KEY,
  EV_REL,
  EV_REP,
  EV_SYN,
  EMPTY_ABS,
  SYN_DROPPED,
  SYN_REPORT,
  capabilities,
  create_device,
  gesture_events,
  has_bit,
  leds_from_evdev,
  leds_to_evdev,
  motion_event,
  translate,
  without_companion_mice,
  x_keycode,
} from './evdev_events.js'
import { gesture_reset } from './touchpad.js'

const IOC_READ = 2
const IOC_WRITE = 1
const EVIOC = (dir, nr, size) => (((dir << 30) | (size << 16) | (0x45 << 8) | nr) >>> 0)
const EVIOCGNAME = (len) => EVIOC(IOC_READ, 0x06, len)
const EVIOCGBIT = (ev, len) => EVIOC(IOC_READ, 0x20 + ev, len)
const EVIOCGABS = (abs) => EVIOC(IOC_READ, 0x40 + abs, S.INPUT_ABSINFO.size)
const EVIOCGKEY = (len) => EVIOC(IOC_READ, 0x18, len)
const EVIOCGLED = (len) => EVIOC(IOC_READ, 0x19, len)
const EVIOCGPROP = (len) => EVIOC(IOC_READ, 0x09, len)
const EVIOCGPHYS = (len) => EVIOC(IOC_READ, 0x07, len)
const EVIOCSLED = (len) => EVIOC(IOC_WRITE, 0x19, len)
const EVIOCGREP = EVIOC(IOC_READ, 0x03, 8)

const O_RDONLY = 0
const O_NONBLOCK = 0x800
const O_CLOEXEC = 0x80000

const KEY_STATE_BYTES = 96, LED_BYTES = 8, PROP_BYTES = 8, ABS_BYTES = 8
const REL_BYTES = 1, NAME_BYTES = 256
const BATCH = 64, MAX_READS = 16

const no_devices = () => []

const event_time = (event) => event.sec * 1000 + Math.floor(event.usec / 1000)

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

const bounded_cstring = async (ptr, size) => {
  const bytes = await read_bytes(ptr, size)
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end))
}

const read_string = async (shim, fd, request) => {
  const ptr = await shim.alloc(NAME_BYTES)
  const rc = await shim.ioctl(fd, request, ptr)
  if (rc < 0) {
    await shim.free(ptr)
    return ''
  }
  const value = await bounded_cstring(ptr, NAME_BYTES)
  await shim.free(ptr)
  return value
}

const pick_axis = async (shim, fd, bits, primary, fallback) => {
  if (has_bit(bits, primary)) {
    const info = await read_absinfo(shim, fd, primary)
    if (info !== null && info.maximum > info.minimum) return { code: primary, info }
  }
  if (!has_bit(bits, fallback)) return { code: null, info: null }
  const info = await read_absinfo(shim, fd, fallback)
  return { code: fallback, info: info !== null && info.maximum > info.minimum ? info : null }
}

const abs_ranges = async (shim, fd) => {
  const bytes = await ioc_bytes(shim, fd, EVIOCGBIT(EV_ABS, ABS_BYTES), ABS_BYTES)
  if (bytes === null) return EMPTY_ABS
  const x = await pick_axis(shim, fd, bytes, ABS_X, ABS_MT_POSITION_X)
  const y = await pick_axis(shim, fd, bytes, ABS_Y, ABS_MT_POSITION_Y)
  const mt = has_bit(bytes, ABS_MT_POSITION_X) || has_bit(bytes, ABS_MT_POSITION_Y)
  const tracking = has_bit(bytes, ABS_MT_TRACKING_ID)
  return { x: x.info, y: y.info, xCode: x.code, yCode: y.code, mt, tracking }
}

const read_key_state = async (shim, fd) => {
  const bytes = await ioc_bytes(shim, fd, EVIOCGKEY(KEY_STATE_BYTES), KEY_STATE_BYTES)
  const keys = new Set()
  if (bytes === null) return keys
  for (let code = 0; code < KEY_STATE_BYTES * 8; code++) if (has_bit(bytes, code)) keys.add(code)
  return keys
}

const read_capabilities = async (shim, fd) => {
  const keys = await ioc_bytes(shim, fd, EVIOCGBIT(EV_KEY, KEY_STATE_BYTES), KEY_STATE_BYTES)
  const rel = await ioc_bytes(shim, fd, EVIOCGBIT(EV_REL, REL_BYTES), REL_BYTES)
  return capabilities(keys, rel)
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
  for (let i = 0; i < 4; i++) mask |= bytes[i] << (i * 8)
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

const open_device = async (shim, path, width, height) => {
  const fd = await shim.open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC, 0)
  if (fd < 0) return null
  const name = await read_string(shim, fd, EVIOCGNAME(NAME_BYTES))
  const phys = await read_string(shim, fd, EVIOCGPHYS(NAME_BYTES))
  const abs = await abs_ranges(shim, fd)
  const caps = await read_capabilities(shim, fd)
  const keys = await read_key_state(shim, fd)
  const props = await ioc_bytes(shim, fd, EVIOCGPROP(PROP_BYTES), PROP_BYTES)
  const rep_bits = await ioc_bytes(shim, fd, EVIOCGBIT(EV_REP, 1), 1)
  const rep = rep_bits !== null && (rep_bits[0] & 0x03) !== 0 ? await read_repeat(shim, fd) : null
  const leds = await read_leds(shim, fd)
  return create_device({ fd, path, name: name || path, phys, props, abs, caps, keys, rep, leds, width, height })
}

const name_of = (entry) => (typeof entry === 'string' ? entry : entry.name)
const path_of = (entry) =>
  typeof entry === 'string' ? `/dev/input/${entry}` : entry.path ?? `/dev/input/${entry.name}`

const event_files = async () => {
  const entries = await Promise.resolve().then(() => readDir('/dev/input')).catch(no_devices)
  return entries.filter((entry) => /^event\d+$/.test(name_of(entry))).map((entry) => path_of(entry))
}

const wanted_device = (filter, device) => {
  if (filter === null || filter === undefined || filter.length === 0) return true
  const base = device.path.split('/').pop()
  return filter.some((entry) => entry === device.path || entry === base || entry === device.name)
}

const read_chunk = async (shim, device, buffer) => {
  const got = await shim.read(device.fd, buffer, BATCH * S.INPUT_EVENT.size)
  if (got <= 0) return []
  const bytes = await read_bytes(buffer, got)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = Math.floor(got / S.INPUT_EVENT.size)
  return Array.from({ length: count }, (_, i) => S.input_event_at(view, i * S.INPUT_EVENT.size))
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
    if (state.input.keyboard.leds === 0) state.input.keyboard.leds = leds_from_evdev(device.leds)
  }
  for (const code of device.keys) {
    const keycode = x_keycode(code)
    if (keycode !== null) state.input.keysDown.add(keycode)
  }
}

const key_diff = (previous, keys, time) => {
  const events = []
  for (const code of previous) {
    const keycode = x_keycode(code)
    if (!keys.has(code) && keycode !== null) events.push({ type: 'key', keycode, pressed: false, time })
  }
  for (const code of keys) {
    const keycode = x_keycode(code)
    if (!previous.has(code) && keycode !== null) events.push({ type: 'key', keycode, pressed: true, time })
  }
  return events
}

const resync = async (shim, device, time) => {
  const previous = device.keys
  const keys = await read_key_state(shim, device.fd)
  Object.assign(device, {
    keys, dx: 0, dy: 0, moved: false, dropped: false, mtSlot: null, lastX: null, lastY: null,
    active: new Set(), slots: [], tap: null, touching: false, clickButton: null, penMode: null,
    penButtons: new Set(), tools: new Set(), toolFingers: 0,
  })
  gesture_reset(device)
  if (device.abs.x !== null) {
    const info = await read_absinfo(shim, device.fd, device.abs.xCode)
    if (info !== null) device.absX = info.value
  }
  if (device.abs.y !== null) {
    const info = await read_absinfo(shim, device.fd, device.abs.yCode)
    if (info !== null) device.absY = info.value
  }
  return key_diff(previous, keys, time)
}

const sync_leds = async (shim, state) => {
  const mask = leds_to_evdev(state.input.keyboard.leds)
  for (const device of state.input.evdev ?? []) {
    if (!device.caps.keyboard || device.lastLeds === mask) continue
    await write_leds(shim, device.fd, mask)
    device.lastLeds = mask
  }
}

const warn_no_input = (devices) => {
  const keyboard = devices.some((device) => device.caps.keyboard)
  const pointer = devices.some((device) => device.caps.pointer || device.useAbs)
  if (devices.length > 0 && keyboard && pointer) return
  if (devices.length === 0) {
    console.error('dominux: no readable /dev/input/event* device: keyboard and pointer will not work')
  } else if (!keyboard) {
    console.error('dominux: no readable keyboard device: keyboard input will not work')
  } else {
    console.error('dominux: no readable pointer device: pointer input will not work')
  }
  console.error('dominux: run `sudo usermod -aG input $USER`, then log out and back in;')
  console.error('dominux: a logind seat session grants the /dev/input ACL automatically')
}

const handle_event = async (shim, state, device, event, emit) => {
  if (event.type === EV_SYN && event.code === SYN_DROPPED) {
    device.dropped = true
    return
  }
  if (event.type === EV_SYN && event.code === SYN_REPORT) {
    if (device.dropped) {
      for (const recovered of await resync(shim, device, event_time(event))) emit(recovered)
      return
    }
    const time = event_time(event)
    const moved = motion_event(device, state.input.pointer, time)
    if (moved !== null) emit(moved)
    for (const gesture of gesture_events(device, time)) emit(gesture)
    return
  }
  if (device.dropped) return
  for (const translated of translate(device, event)) emit(translated)
}

export const open_input = async ({ screenWidth = 1280, screenHeight = 800, filter = null } = {}) => {
  const shim = await load_shim()
  const opened = []
  for (const path of await event_files()) {
    const device = await open_device(shim, path, screenWidth, screenHeight)
    if (device !== null) opened.push(device)
  }
  const devices = without_companion_mice(opened).filter((device) => wanted_device(filter, device))
  for (const device of opened) if (!devices.includes(device)) await shim.close(device.fd)
  const drain = async (state) => {
    state.input.evdev = devices
    const emit = (event) => feed(state, [event])
    const buffer = await shim.alloc(BATCH * S.INPUT_EVENT.size)
    for (const device of devices) {
      apply_device_defaults(state, device)
      let reads = 0
      while (reads < MAX_READS) {
        const chunk = await read_chunk(shim, device, buffer)
        if (chunk.length === 0) break
        reads += 1
        for (const event of chunk) await handle_event(shim, state, device, event, emit)
      }
    }
    await shim.free(buffer)
    await sync_leds(shim, state)
  }
  const close = async () => {
    for (const device of devices) await shim.close(device.fd)
  }
  warn_no_input(devices)
  return {
    fds: devices.map((device) => ({ fd: device.fd, kind: 'input', name: device.name, path: device.path })),
    devices,
    drain,
    close,
  }
}
