import { readFile } from 'rt:io'
import { the_error, the_null } from '../async.js'
import * as S from './structs.js'
import { button, key, keyboard_of, motion, pointer_of, scroll } from '../server/input.js'
import { device_master, device_source } from '../server/devices.js'
import { EVIOCGRAB, read_absinfo, read_key_state, write_leds } from './evdev_probe.js'
import {
  EV_KEY,
  EV_SYN,
  gesture_events,
  leds_from_evdev,
  leds_to_evdev,
  motion_event,
  SYN_DROPPED,
  SYN_REPORT,
  sync_events,
  translate,
  x_keycode,
} from './evdev_events.js'
import { gesture_reset } from './touchpad.js'
import { vt_target } from './evdev_vt.js'
export const BATCH = 64
const EAGAIN = 11, EWOULDBLOCK = 11, INPUT_MAJOR = 13
const event_number = (path) => {
  const match = /^event(\d+)$/.exec(String(path ?? '').split('/').pop() ?? '')
  return match === null ? null : Number(match[1])
}
export const default_devnum = async (path) => {
  const base = String(path ?? '').split('/').pop() ?? ''
  const text = await readFile(`/sys/class/input/${base}/dev`, { encoding: 'utf8' }).catch(the_null)
  if (typeof text === 'string') {
    const match = /^(\d+):(\d+)/.exec(text.trim())
    if (match !== null) return { major: Number(match[1]), minor: Number(match[2]) }
  }
  const index = event_number(path)
  if (index === null) return null
  return { major: INPUT_MAJOR, minor: 64 + index }
}
export const grab_device = async (shim, device, grab) => {
  if (typeof shim.ioctl_val !== 'function') return null
  const rc = await shim.ioctl_val(device.fd, EVIOCGRAB, grab ? 1 : 0).catch(the_error)
  if (rc instanceof Error || rc < 0) return rc instanceof Error ? rc : null
  device.grabbed = grab
  return null
}
const event_time = (event) => event.sec * 1000 + Math.floor(event.usec / 1000)
const event_epoch = (state, mono) => {
  const stamp = Number(mono ?? 0)
  if (!(stamp > 0)) return Date.now()
  if (!(state.monoOffset > 0)) state.monoOffset = Date.now() - stamp
  return stamp + state.monoOffset
}
export const feed = (state, device, events) => {
  const source = device_source(device, state)
  if (source === null || source.floating === true) return
  for (const event of events) {
    state.time = event_epoch(state, event.time)
    if (event.type === 'motion') motion(state, event.x, event.y, event.dx, event.dy, source)
    if (event.type === 'button') button(state, event.button, event.pressed, source)
    if (event.type === 'key') key(state, event.keycode, event.pressed, source)
    if (event.type === 'scroll') scroll(state, event.horizontal ?? 0, event.vertical ?? 0, source)
  }
}
const attached_keyboard = (state, device) => {
  const master = device_master(state, device)
  return keyboard_of(state, master) ?? state.input.keyboard
}
export const apply_device_defaults = (state, device) => {
  if (device.applied) return
  device.applied = true
  const keyboard = attached_keyboard(state, device)
  if (device.caps.keyboard && device.rep !== null) {
    if (device.rep.delay > 0) keyboard.repeatDelay = device.rep.delay
    if (device.rep.period > 0) {
      keyboard.repeatInterval = device.rep.period
      keyboard.repeatRate = Math.max(1, Math.round(1000 / device.rep.period))
    }
    if (keyboard.leds === 0) keyboard.leds = leds_from_evdev(device.leds)
  }
  for (const code of device.keys) {
    const keycode = x_keycode(code)
    if (keycode !== null) keyboard.keysDown.add(keycode)
  }
}
export const read_chunk = async (shim, device, buffer) => {
  const got = await shim.read(device.fd, buffer, BATCH * S.INPUT_EVENT.size)
  if (got < 0) {
    const err = typeof shim.errno === 'function' ? await shim.errno() : EAGAIN
    if (err !== EAGAIN && err !== EWOULDBLOCK) {
      device.dead = true
      device.deadErrno = err
    }
    return []
  }
  if (got === 0) return []
  const bytes = await shim.read_bytes(buffer, got)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = Math.floor(got / S.INPUT_EVENT.size)
  return Array.from({ length: count }, (_, i) => S.input_event_at(view, i * S.INPUT_EVENT.size))
}
export const resync = async (shim, device, time) => {
  const previous = device.keys
  const previous_active = device.touching || device.active.size > 0, keys = await read_key_state(shim, device.fd)
  Object.assign(device, {
    keys,
    dx: 0,
    dy: 0,
    moved: false,
    dropped: false,
    mtSlot: null,
    lastX: null,
    lastY: null,
    active: new Set(),
    slots: [],
    tap: null,
    touching: false,
    clickButton: null,
    penMode: null,
    penButtons: new Set(),
    tools: new Set(),
    toolFingers: 0,
    vtKey: 0,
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
  return sync_events(device, previous, keys, time, previous_active)
}
export const sync_leds = async (shim, state) => {
  for (const device of state.input.evdev ?? []) {
    if (!device.caps.keyboard || device.paused === true) continue
    const keyboard = attached_keyboard(state, device), mask = leds_to_evdev(keyboard.leds ?? 0)
    if (device.lastLeds === mask) continue
    await write_leds(shim, device.fd, mask)
    device.lastLeds = mask
  }
}
export const warn_no_input = (devices) => {
  const keyboard = devices.some((device) => device.caps.keyboard)
  const pointer = devices.some((device) => device.caps.pointer || device.useAbs)
  if (devices.length > 0 && keyboard && pointer) return
  if (devices.length === 0) {
    console.error('dominux: no readable /dev/input/event* device: keyboard and pointer will not work')
  } else if (!keyboard) console.error('dominux: no readable keyboard device: keyboard input will not work')
  else console.error('dominux: no readable pointer device: pointer input will not work')
  console.error('dominux: run `sudo usermod -aG input $USER`, then log out and back in;')
  console.error('dominux: a logind seat session grants the /dev/input ACL automatically')
}
const consume_vt_key = async (device, event, vt) => {
  if (vt?.active !== true || event.type !== EV_KEY) return false
  if (event.value === 1) {
    const target = vt_target(device.keys, event.code)
    if (target === 0) return false
    device.vtKey = event.code
    await vt.switch_to(target)
    return true
  }
  if (event.value !== 0 || device.vtKey !== event.code) return false
  device.vtKey = 0
  return true
}
export const handle_event = async (shim, state, device, event, emit, vt) => {
  if (event.type === EV_SYN && event.code === SYN_DROPPED) {
    device.dropped = true
    return
  }
  if (event.type === EV_SYN && event.code === SYN_REPORT) {
    if (device.dropped) {
      for (const recovered of await resync(shim, device, event_time(event))) emit(recovered)
      return
    }
    const time = event_time(event), master = device_master(state, device)
    const pointer = pointer_of(state, master) ?? state.input.pointer, moved = motion_event(device, pointer, time)
    if (moved !== null) emit(moved)
    for (const gesture of gesture_events(device, time)) emit(gesture)
    return
  }
  if (device.dropped) return
  if (event.type === EV_KEY && event.value !== 2) {
    if (event.value !== 0) device.keys.add(event.code)
    else device.keys.delete(event.code)
  }
  if (await consume_vt_key(device, event, vt)) return
  for (const translated of translate(device, event)) emit(translated)
}
