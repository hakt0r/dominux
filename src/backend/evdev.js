import { load_shim } from './shim.js'
import { the_error } from '../async.js'
import * as S from './structs.js'
import { attach_evdev, detach_evdev } from '../server/devices.js'
import { event_files, open_device, wanted_device } from './evdev_probe.js'
import { is_companion_mouse, release_events, without_companion_mice } from './evdev_events.js'
import { create_vt_control, IDLE_VT } from './evdev_vt.js'
import {
  apply_device_defaults,
  BATCH,
  default_devnum,
  feed,
  grab_device,
  handle_event,
  read_chunk,
  resync,
  sync_leds,
  warn_no_input,
} from './evdev-feed.js'
const MAX_READS = 16, DISCARD_READS = 64, RESCAN_MS = 1000
export const open_input = async (
  {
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
  } = {},
) => {
  const shim = provided ?? await load_shim()
  const vt = vt_control ?? (vtMode === 'handover' ? await create_vt_control({ shim }) : IDLE_VT)
  const scan_paths = list_paths ?? event_files, devices = [], activePaths = new Map(), ignored = new Set()
  const resolver = devnum_of ?? ((path) => default_devnum(path))
  let initialized = false, lastScan = 0, paused = false, lastState = attached, logindWatch = null
  const register = (state, device) => {
    attach_evdev(state, device)
    apply_device_defaults(state, device)
  }
  const release_logind = async (devnum) => {
    if (logind === null || typeof logind.release_device !== 'function' || devnum === null) return null
    await Promise.resolve().then(() => logind.release_device({ devnum })).catch(the_error)
    return null
  }
  const remove_active = async (state, device, close = true) => {
    const index = devices.indexOf(device)
    if (index >= 0) devices.splice(index, 1)
    activePaths.delete(device.path)
    if (state != null) feed(state, device, release_events(device, 0))
    if (state != null) detach_evdev(state, device)
    if (state != null) state.input.evdev = devices
    if (device.grabbed === true) await grab_device(shim, device, false)
    if (device.fromLogind === true) await release_logind(device.devnum)
    if (close && device.fd >= 0) {
      await shim.close(device.fd)
      device.fd = -1
    }
  }
  const take_logind = async (path) => {
    if (logind === null || typeof logind.take_device !== 'function') return null
    const devnum = await Promise.resolve().then(() => resolver(path)).catch(the_error)
    if (devnum instanceof Error || devnum === null) return null
    const taken = await Promise.resolve().then(() => logind.take_device({ path, devnum })).catch(the_error)
    if (taken instanceof Error || !taken?.ok || !Number.isInteger(taken.fd) || taken.fd < 0) return { devnum }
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
      else if (taken.fd !== undefined) await shim.close(taken.fd).catch(the_error)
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
    for (const device of [...devices]) if (!listed.has(device.path) || device.dead) await remove_active(state, device)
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
      for (const other of devices) if (is_companion_mouse(other, group)) await remove_active(state, other)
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
  const initial = await scan_paths(), raw = []
  for (const path of initial) {
    const device = await open_raw(path)
    if (device !== null) raw.push(device)
    else ignored.add(path)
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
    const source = state ?? lastState, stamp = now()
    for (const device of devices) {
      if (device.grabbed === true) await grab_device(shim, device, false)
      if (source != null) feed(source, device, release_events(device, stamp))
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
    const stamp = now(), buffer = await shim.alloc(BATCH * S.INPUT_EVENT.size)
    try {
      for (const device of [...devices]) {
        if (device.paused) continue
        if (device.dead) continue
        await discard_queue(device, buffer)
        if (device.dead) {
          if (source != null) await remove_active(source, device)
          continue
        }
        await grab_device(shim, device, grab)
        const recovered = await resync(shim, device, stamp)
        if (source != null) {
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
    const device =
      devices.find((entry) =>
        entry.devnum !== null && entry.devnum.major === resume.major && entry.devnum.minor === resume.minor
      ) ?? null
    if (device === null) {
      if (Number.isInteger(resume.fd) && resume.fd >= 0) await shim.close(resume.fd).catch(the_error)
      return null
    }
    if (device.grabbed === true) await grab_device(shim, device, false)
    if (device.fd >= 0) await shim.close(device.fd).catch(the_error)
    device.fd = resume.fd
    device.dead = false
    device.paused = false
    device.dropped = false
    device.fromLogind = true
    return device
  }
  const watch_logind = async () => {
    if (logind === null || typeof logind.watch !== 'function' || logindWatch !== null) return null
    const watched = await Promise.resolve().then(() =>
      logind.watch({
        on_pause: async (pause, decision) => {
          await paused_state(lastState)
          return decision
        },
        on_resume: async (resume, decision) => {
          if (Number.isInteger(resume.fd) && resume.fd >= 0) await replace_fd(resume)
          await resumed_state(lastState)
          return decision
        },
      })
    ).catch(the_error)
    if (watched instanceof Error || !watched || watched.ok === false) return null
    logindWatch = watched
    return null
  }
  await watch_logind()
  const drain = async (state) => {
    lastState = state
    if (logind !== null && typeof logind.tick === 'function') {
      await Promise.resolve().then(() => logind.tick()).catch(the_error)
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
    if (logind !== null && typeof logind.close === 'function') {
      await Promise.resolve().then(() => logind.close()).catch(the_error)
    }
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
