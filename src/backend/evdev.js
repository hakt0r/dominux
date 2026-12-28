// evdev — /dev/input/event* discovery, hotplug rescan and the drain loop. Ioctl
// probing lives in evdev_probe.js and pure event translation in evdev_events.js.

import { readFile } from 'rt:io'
import { load_shim } from './shim.js'
import * as S from './structs.js'
import { keyboard_of, motion, button, key, pointer_of, scroll } from '../server/input.js'
import { attach_evdev, detach_evdev, device_master, device_source } from '../server/devices.js'
import {
  EVIOCGRAB,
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
import { IDLE_VT, create_vt_control, vt_target } from './evdev_vt.js'

const BATCH = 64
const MAX_READS = 16
const DISCARD_READS = 64
const RESCAN_MS = 1000
const EAGAIN = 11
const EWOULDBLOCK = 11
const ERROR = (error) => error
const as_null = () => null
const INPUT_MAJOR = 13

const event_number = (path) => {
  const match = /^event(\d+)$/.exec(String(path ?? '').split('/').pop() ?? '')
  return match === null ? null : Number(match[1])
}

export const default_devnum = async (path) => {
  const base = String(path ?? '').split('/').pop() ?? ''
  const text = await readFile(`/sys/class/input/${base}/dev`, { encoding: 'utf8' }).catch(as_null)
  if (typeof text === 'string') {
    const match = /^(\d+):(\d+)/.exec(text.trim())
    if (match !== null) return { major: Number(match[1]), minor: Number(match[2]) }
  }
  const index = event_number(path)
  if (index === null) return null
  return { major: INPUT_MAJOR, minor: 64 + index }
}

const grab_device = async (shim, device, grab) => {
  if (typeof shim.ioctl_val !== 'function') return null
  const rc = await shim.ioctl_val(device.fd, EVIOCGRAB, grab ? 1 : 0).catch(ERROR)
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

const feed = (state, device, events) => {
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

const apply_device_defaults = (state, device) => {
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
  for (const device of state.input.evdev ?? []) {
    if (!device.caps.keyboard || device.paused === true) continue
    const keyboard = attached_keyboard(state, device)
    const mask = leds_to_evdev(keyboard.leds ?? 0)
    if (device.lastLeds === mask) continue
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
    const master = device_master(state, device)
    const pointer = pointer_of(state, master) ?? state.input.pointer
    const moved = motion_event(device, pointer, time)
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
  vtMode = 'handover',
  grab = true,
  logind = null,
  devnum_of = null,
} = {}) => {
  const shim = provided ?? await load_shim()
  const vt = vt_control ?? (vtMode === 'handover' ? await create_vt_control({ shim }) : IDLE_VT)
  const scan_paths = list_paths ?? event_files
  const devices = []
  const activePaths = new Map()
  const ignored = new Set()
  const resolver = devnum_of ?? ((path) => default_devnum(path))
  let initialized = false
  let lastScan = 0
  let paused = false
  let lastState = attached
  let logindWatch = null

  const register = (state, device) => {
    attach_evdev(state, device)
    apply_device_defaults(state, device)
  }

  const release_logind = async (devnum) => {
    if (logind === null || typeof logind.release_device !== 'function' || devnum === null) return null
    await Promise.resolve().then(() => logind.release_device({ devnum })).catch(ERROR)
    return null
  }

  const remove_active = async (state, device, close = true) => {
    const index = devices.indexOf(device)
    if (index >= 0) devices.splice(index, 1)
    activePaths.delete(device.path)
    if (state !== null && state !== undefined) feed(state, device, release_events(device, 0))
    if (state !== null && state !== undefined) detach_evdev(state, device)
    if (state !== null && state !== undefined) state.input.evdev = devices
    if (device.grabbed === true) await grab_device(shim, device, false)
    if (device.fromLogind === true) await release_logind(device.devnum)
    if (close && device.fd >= 0) {
      await shim.close(device.fd)
      device.fd = -1
    }
  }

  const take_logind = async (path) => {
    if (logind === null || typeof logind.take_device !== 'function') return null
    const devnum = await Promise.resolve().then(() => resolver(path)).catch(ERROR)
    if (devnum instanceof Error || devnum === null) return null
    const taken = await Promise.resolve().then(() => logind.take_device({ path, devnum })).catch(ERROR)
    if (taken instanceof Error || !taken?.ok || !Number.isInteger(taken.fd) || taken.fd < 0) {
      return { devnum }
    }
    return { fd: taken.fd, devnum, paused: taken.paused === true, logind: true }
  }

  const open_raw = async (path) => {
    const taken = await take_logind(path)
    const device = await open_device(
      shim,
      path,
      attached?.screen?.width ?? screenWidth,
      attached?.screen?.height ?? screenHeight,
      {
        ...(taken === null ? {} : { fd: taken.fd, devnum: taken.devnum, logind: taken.logind === true }),
      },
    )
    if (taken !== null && taken.devnum) {
      if (device !== null) device.devnum = taken.devnum
      else if (taken.fd !== undefined) await shim.close(taken.fd).catch(ERROR)
    }
    if (device !== null) {
      if (taken !== null && taken.paused === true) device.paused = true
      await grab_device(shim, device, grab)
    }
    return device
  }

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
        if (device.grabbed === true) await grab_device(shim, device, false)
        await shim.close(device.fd)
        continue
      }
      for (const other of devices) {
        if (is_companion_mouse(other, group)) await remove_active(state, other)
      }
      if (!wanted_device(filter, device)) {
        ignored.add(path)
        if (device.grabbed === true) await grab_device(shim, device, false)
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
      if (device.grabbed === true) await grab_device(shim, device, false)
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

  const paused_state = async (state) => {
    if (paused) return null
    paused = true
    const source = state ?? lastState
    const stamp = now()
    for (const device of devices) {
      if (device.grabbed === true) await grab_device(shim, device, false)
      if (source !== null && source !== undefined) feed(source, device, release_events(device, stamp))
      device.keys.clear()
      device.touching = false
      device.dropped = false
      device.lastX = null
      device.lastY = null
    }
    return null
  }

  const discard_queue = async (device, buffer) => {
    let reads = 0
    while (reads < DISCARD_READS) {
      const chunk = await read_chunk(shim, device, buffer)
      if (device.dead) break
      if (chunk.length === 0) break
      reads += 1
    }
    return null
  }

  const resumed_state = async (state) => {
    const source = state ?? lastState
    paused = false
    const stamp = now()
    const buffer = await shim.alloc(BATCH * S.INPUT_EVENT.size)
    try {
      for (const device of [...devices]) {
        if (device.paused) continue
        if (device.dead) continue
        await discard_queue(device, buffer)
        if (device.dead) {
          if (source !== null && source !== undefined) await remove_active(source, device)
          continue
        }
        await grab_device(shim, device, grab)
        const recovered = await resync(shim, device, stamp)
        if (source !== null && source !== undefined) {
          const emit = (event) => feed(source, device, [event])
          for (const event of recovered) emit(event)
        }
      }
    } finally {
      await shim.free(buffer)
    }
    return null
  }

  const replace_fd = async (resume) => {
    const device = devices.find((entry) => entry.devnum !== null && entry.devnum.major === resume.major && entry.devnum.minor === resume.minor) ?? null
    if (device === null) {
      if (Number.isInteger(resume.fd) && resume.fd >= 0) await shim.close(resume.fd).catch(ERROR)
      return null
    }
    if (device.grabbed === true) await grab_device(shim, device, false)
    if (device.fd >= 0) await shim.close(device.fd).catch(ERROR)
    device.fd = resume.fd
    device.dead = false
    device.paused = false
    device.dropped = false
    device.fromLogind = true
    return device
  }

  const watch_logind = async () => {
    if (logind === null || typeof logind.watch !== 'function' || logindWatch !== null) return null
    const watched = await Promise.resolve().then(() => logind.watch({
      on_pause: async (pause, decision) => {
        await paused_state(lastState)
        return decision
      },
      on_resume: async (resume, decision) => {
        if (Number.isInteger(resume.fd) && resume.fd >= 0) await replace_fd(resume)
        await resumed_state(lastState)
        return decision
      },
    })).catch(ERROR)
    if (watched instanceof Error || !watched || watched.ok === false) return null
    logindWatch = watched
    return null
  }

  await watch_logind()

  const drain = async (state) => {
    lastState = state
    if (logind !== null && typeof logind.tick === 'function') {
      await Promise.resolve().then(() => logind.tick()).catch(ERROR)
    }
    if (paused) return null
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
      if (device.dead || device.paused) continue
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
    if (logindWatch !== null && typeof logindWatch.close === 'function') logindWatch.close()
    logindWatch = null
    for (const device of devices) {
      if (device.grabbed === true) await grab_device(shim, device, false)
      if (device.fromLogind === true) await release_logind(device.devnum)
      if (device.fd >= 0) {
        await shim.close(device.fd)
        device.fd = -1
      }
    }
    if (logind !== null && typeof logind.close === 'function') await Promise.resolve().then(() => logind.close()).catch(ERROR)
    await vt.close()
  }

  warn_no_input(devices)
  return {
    get fds() {
      if (paused) return []
      return devices
        .filter((device) => !device.paused)
        .map((device) => ({ fd: device.fd, kind: 'input', name: device.name, path: device.path }))
    },
    get devices() {
      return devices
    },
    get paused() {
      return paused
    },
    pause: (state = null) => paused_state(state),
    resume: (state = null) => resumed_state(state),
    drain,
    close,
  }
}
