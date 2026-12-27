// evdev — /dev/input/event* discovery, hotplug rescan and the drain loop. Ioctl
// probing lives in evdev_probe.js and pure event translation in evdev_events.js.

import { load_shim } from './shim.js'
import * as S from './structs.js'
import { motion, button, key, scroll } from '../server/input.js'
import { attach_evdev, detach_evdev, device_source } from '../server/devices.js'
import {
  event_files,
  open_device,
  read_absinfo,
  read_key_state,
  wanted_device,
  write_leds,
} from './evdev_probe.js'
import {
  EV_KEY,
  EV_SYN,
  SYN_DROPPED,
  SYN_REPORT,
  gesture_events,
  is_companion_mouse,
  leds_from_evdev,
  leds_to_evdev,
  motion_event,
  release_events,
  sync_events,
  translate,
  without_companion_mice,
  x_keycode,
} from './evdev_events.js'
import { gesture_reset } from './touchpad.js'
import { create_vt_control, vt_target } from './evdev_vt.js'

const BATCH = 64
const MAX_READS = 16
const RESCAN_MS = 1000
const EAGAIN = 11
const EWOULDBLOCK = 11

const event_time = (event) => event.sec * 1000 + Math.floor(event.usec / 1000)

const event_epoch = (state, mono) => {
  const stamp = Number(mono ?? 0)
  if (!(stamp > 0)) return Date.now()
  if (!(state.monoOffset > 0)) state.monoOffset = Date.now() - stamp
  return stamp + state.monoOffset
}

const feed = (state, device, events) => {
  const source = device_source(device)
  for (const event of events) {
    state.time = event_epoch(state, event.time)
    if (event.type === 'motion') motion(state, event.x, event.y, event.dx, event.dy, source)
    if (event.type === 'button') button(state, event.button, event.pressed, source)
    if (event.type === 'key') key(state, event.keycode, event.pressed, source)
    if (event.type === 'scroll') scroll(state, event.horizontal ?? 0, event.vertical ?? 0, source)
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

const read_chunk = async (shim, device, buffer) => {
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

const resync = async (shim, device, time) => {
  const previous = device.keys
  const previous_active = device.touching || device.active.size > 0
  const keys = await read_key_state(shim, device.fd)
  Object.assign(device, {
    keys, dx: 0, dy: 0, moved: false, dropped: false, mtSlot: null, lastX: null, lastY: null,
    active: new Set(), slots: [], tap: null, touching: false, clickButton: null, penMode: null,
    penButtons: new Set(), tools: new Set(), toolFingers: 0, vtKey: 0,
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

const handle_event = async (shim, state, device, event, emit, vt) => {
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
  if (event.type === EV_KEY && event.value !== 2) {
    if (event.value !== 0) device.keys.add(event.code)
    else device.keys.delete(event.code)
  }
  if (await consume_vt_key(device, event, vt)) return
  for (const translated of translate(device, event)) emit(translated)
}

export const open_input = async ({
  screenWidth = 1280,
  screenHeight = 800,
  filter = null,
  shim: provided = null,
  list_paths = null,
  rescan_ms = RESCAN_MS,
  now = Date.now,
  state: attached = null,
  vt: vt_control = null,
} = {}) => {
  const shim = provided ?? await load_shim()
  const vt = vt_control ?? await create_vt_control({ shim })
  const scan_paths = list_paths ?? event_files
  const devices = []
  const activePaths = new Map()
  const ignored = new Set()
  let initialized = false
  let lastScan = 0

  const register = (state, device) => {
    attach_evdev(state, device)
    apply_device_defaults(state, device)
  }

  const remove_active = async (state, device, close = true) => {
    const index = devices.indexOf(device)
    if (index >= 0) devices.splice(index, 1)
    activePaths.delete(device.path)
    feed(state, device, release_events(device, 0))
    detach_evdev(state, device)
    state.input.evdev = devices
    if (close && device.fd >= 0) {
      await shim.close(device.fd)
      device.fd = -1
    }
  }

  const open_raw = (path) => open_device(
    shim,
    path,
    attached?.screen?.width ?? screenWidth,
    attached?.screen?.height ?? screenHeight,
  )

  const scan = async (state) => {
    const paths = await scan_paths()
    const listed = new Set(paths)
    for (const device of [...devices]) {
      if (!listed.has(device.path) || device.dead) await remove_active(state, device)
    }
    for (const path of [...ignored]) if (!listed.has(path)) ignored.delete(path)
    for (const path of paths) {
      if (activePaths.has(path) || ignored.has(path)) continue
      const device = await open_raw(path)
      if (device === null) {
        ignored.add(path)
        continue
      }
      const group = [...devices, device]
      if (is_companion_mouse(device, group)) {
        ignored.add(path)
        await shim.close(device.fd)
        continue
      }
      for (const other of devices) {
        if (is_companion_mouse(other, group)) await remove_active(state, other)
      }
      if (!wanted_device(filter, device)) {
        ignored.add(path)
        await shim.close(device.fd)
        continue
      }
      devices.push(device)
      activePaths.set(path, device)
      state.input.evdev = devices
      register(state, device)
    }
    state.input.evdev = devices
  }

  const initial = await scan_paths()
  const raw = []
  for (const path of initial) {
    const device = await open_raw(path)
    if (device !== null) {
      raw.push(device)
    } else {
      ignored.add(path)
    }
  }
  const accepted = without_companion_mice(raw).filter((device) => wanted_device(filter, device))
  for (const device of raw) {
    if (accepted.includes(device)) {
      devices.push(device)
      activePaths.set(device.path, device)
    } else {
      ignored.add(device.path)
      await shim.close(device.fd)
      device.fd = -1
    }
  }
  lastScan = now()
  if (attached !== null) {
    attached.input.evdev = devices
    for (const device of devices) register(attached, device)
    initialized = true
  }

  const drain = async (state) => {
    state.input.evdev = devices
    if (!initialized) {
      initialized = true
      for (const device of devices) register(state, device)
    }
    const stamp = now()
    if (stamp - lastScan >= rescan_ms) {
      lastScan = stamp
      await scan(state)
    }
    const buffer = await shim.alloc(BATCH * S.INPUT_EVENT.size)
    for (const device of [...devices]) {
      if (device.dead) continue
      const emit = (event) => feed(state, device, [event])
      let reads = 0
      while (reads < MAX_READS) {
        const chunk = await read_chunk(shim, device, buffer)
        if (device.dead) break
        if (chunk.length === 0) break
        reads += 1
        for (const event of chunk) await handle_event(shim, state, device, event, emit, vt)
      }
      if (device.dead) {
        await remove_active(state, device)
        lastScan = stamp - rescan_ms
      }
    }
    await shim.free(buffer)
    await sync_leds(shim, state)
  }

  const close = async () => {
    for (const device of devices) {
      if (device.fd >= 0) {
        await shim.close(device.fd)
        device.fd = -1
      }
    }
    await vt.close()
  }

  warn_no_input(devices)
  return {
    get fds() {
      return devices.map((device) => ({ fd: device.fd, kind: 'input', name: device.name, path: device.path }))
    },
    get devices() {
      return devices
    },
    drain,
    close,
  }
}
