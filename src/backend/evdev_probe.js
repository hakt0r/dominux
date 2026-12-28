// evdev_probe — EVIOC ioctl decoding and device-record construction. The drain
// loop and hotplug scan live in evdev.js.

import { readDir } from 'rt:io'
import * as S from './structs.js'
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
  EMPTY_ABS,
  capabilities,
  create_device,
  has_bit,
  x_keycode,
} from './evdev_events.js'

const IOC_READ = 2
const IOC_WRITE = 1
const EVIOC = (dir, nr, size) => (((dir << 30) | (size << 16) | (0x45 << 8) | nr) >>> 0)
export const EVIOCGNAME = (len) => EVIOC(IOC_READ, 0x06, len)
export const EVIOCGBIT = (ev, len) => EVIOC(IOC_READ, 0x20 + ev, len)
export const EVIOCGABS = (abs) => EVIOC(IOC_READ, 0x40 + abs, S.INPUT_ABSINFO.size)
export const EVIOCGKEY = (len) => EVIOC(IOC_READ, 0x18, len)
export const EVIOCGLED = (len) => EVIOC(IOC_READ, 0x19, len)
export const EVIOCGPROP = (len) => EVIOC(IOC_READ, 0x09, len)
export const EVIOCGPHYS = (len) => EVIOC(IOC_READ, 0x07, len)
export const EVIOCSLED = (len) => EVIOC(IOC_WRITE, 0x19, len)
export const EVIOCGREP = EVIOC(IOC_READ, 0x03, 8)
export const EVIOCGRAB = EVIOC(IOC_WRITE, 0x90, 4)

export const O_RDONLY = 0
export const O_NONBLOCK = 0x800
export const O_CLOEXEC = 0x80000

export const KEY_STATE_BYTES = 96
const LED_BYTES = 8
const PROP_BYTES = 8
const ABS_BYTES = 8
const REL_BYTES = 2
const NAME_BYTES = 256

const no_devices = () => []

const ioc_bytes = async (shim, fd, request, size) => {
  const ptr = await shim.alloc(size)
  const rc = await shim.ioctl(fd, request, ptr)
  if (rc < 0) {
    await shim.free(ptr)
    return null
  }
  const bytes = await shim.read_bytes(ptr, size)
  await shim.free(ptr)
  return bytes
}

export const read_absinfo = async (shim, fd, code) => {
  const ptr = await shim.alloc(S.INPUT_ABSINFO.size)
  const rc = await shim.ioctl(fd, EVIOCGABS(code), ptr)
  if (rc < 0) {
    await shim.free(ptr)
    return null
  }
  const bytes = await shim.read_bytes(ptr, S.INPUT_ABSINFO.size)
  await shim.free(ptr)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const at = (offset) => view.getInt32(offset, true)
  return {
    value: at(S.INPUT_ABSINFO.value),
    minimum: at(S.INPUT_ABSINFO.minimum),
    maximum: at(S.INPUT_ABSINFO.maximum),
    fuzz: at(S.INPUT_ABSINFO.fuzz),
    flat: at(S.INPUT_ABSINFO.flat),
    resolution: at(S.INPUT_ABSINFO.resolution),
  }
}

const bounded_cstring = async (shim, ptr, size) => {
  const bytes = await shim.read_bytes(ptr, size)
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
  const value = await bounded_cstring(shim, ptr, NAME_BYTES)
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

export const read_key_state = async (shim, fd) => {
  const bytes = await ioc_bytes(shim, fd, EVIOCGKEY(KEY_STATE_BYTES), KEY_STATE_BYTES)
  const keys = new Set()
  if (bytes === null) return keys
  for (let code = 0; code < KEY_STATE_BYTES * 8; code++) if (has_bit(bytes, code)) keys.add(code)
  return keys
}

const key_codes_of = (bytes) => {
  if (bytes === null) return []
  const codes = []
  for (let code = 0; code < bytes.length * 8; code++) {
    if (!has_bit(bytes, code)) continue
    const keycode = x_keycode(code)
    if (keycode !== null) codes.push(keycode)
  }
  return codes
}

const read_capabilities = async (shim, fd) => {
  const keys = await ioc_bytes(shim, fd, EVIOCGBIT(EV_KEY, KEY_STATE_BYTES), KEY_STATE_BYTES)
  const rel = await ioc_bytes(shim, fd, EVIOCGBIT(EV_REL, REL_BYTES), REL_BYTES)
  return { ...capabilities(keys, rel), keyCodes: key_codes_of(keys) }
}

const read_repeat = async (shim, fd) => {
  const bytes = await ioc_bytes(shim, fd, EVIOCGREP, 8)
  if (bytes === null) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { delay: view.getUint32(0, true), period: view.getUint32(4, true) }
}

export const read_leds = async (shim, fd) => {
  const bytes = await ioc_bytes(shim, fd, EVIOCGLED(LED_BYTES), LED_BYTES)
  if (bytes === null) return 0
  let mask = 0
  for (let i = 0; i < 4; i++) mask |= bytes[i] << (i * 8)
  return mask >>> 0
}

export const write_leds = async (shim, fd, mask) => {
  const ptr = await shim.alloc(LED_BYTES)
  const bytes = new Uint8Array(LED_BYTES)
  for (let i = 0; i < 4; i++) bytes[i] = (mask >>> (i * 8)) & 0xff
  await shim.write_bytes(ptr, bytes)
  await shim.ioctl(fd, EVIOCSLED(LED_BYTES), ptr)
  await shim.free(ptr)
}

export const open_device = async (shim, path, width, height, options = {}) => {
  const supplied = Number.isInteger(options.fd) && options.fd >= 0 ? options.fd : null
  const fd = supplied !== null ? supplied : await shim.open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC, 0)
  if (!(fd >= 0)) return null
  const name = await read_string(shim, fd, EVIOCGNAME(NAME_BYTES))
  const phys = await read_string(shim, fd, EVIOCGPHYS(NAME_BYTES))
  const abs = await abs_ranges(shim, fd)
  const caps = await read_capabilities(shim, fd)
  const keys = await read_key_state(shim, fd)
  const props = await ioc_bytes(shim, fd, EVIOCGPROP(PROP_BYTES), PROP_BYTES)
  const rep_bits = await ioc_bytes(shim, fd, EVIOCGBIT(EV_REP, 1), 1)
  const rep = rep_bits !== null && (rep_bits[0] & 0x03) !== 0 ? await read_repeat(shim, fd) : null
  const leds = await read_leds(shim, fd)
  const device = create_device({
    fd, path, name: name || path, phys, props, abs, caps, keys, keyCodes: caps.keyCodes, rep, leds, width, height,
  })
  device.devnum = options.devnum ?? null
  device.grabbed = false
  device.paused = false
  device.fromLogind = options.logind === true
  return device
}

const name_of = (entry) => (typeof entry === 'string' ? entry : entry.name)
const path_of = (entry) =>
  typeof entry === 'string' ? `/dev/input/${entry}` : entry.path ?? `/dev/input/${entry.name}`

export const event_files = async () => {
  const entries = await Promise.resolve().then(() => readDir('/dev/input')).catch(no_devices)
  return entries.filter((entry) => /^event\d+$/.test(name_of(entry))).map((entry) => path_of(entry))
}

export const wanted_device = (filter, device) => {
  if (filter === null || filter === undefined || filter.length === 0) return true
  const base = device.path.split('/').pop()
  return filter.some((entry) => entry === device.path || entry === base || entry === device.name)
}
