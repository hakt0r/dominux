// display — the integration contract main.js drives: KMS + Vulkan + evdev, or a
// headless screen with no fds. Startup failures reject with the original Error.

import {
  open_drm,
  pick_mode,
  find_primary_plane,
  find_cursor_plane,
  create_mode_blob,
  add_fb2,
  create_scanout_buffers,
  write_dumb_full,
  prime_fd_to_handle,
  set_crtc,
  page_flip,
  atomic_flip,
  wait_page_flip,
  plane_modifiers,
  DRM_FORMAT_XRGB8888,
  DRM_FORMAT_MOD_LINEAR,
} from './drm.js'
import { create_vulkan, create_scanout_image } from './vulkan.js'
import { create_renderer } from './vk/renderer.js'
import { open_input } from './evdev.js'
import { load_shim } from './shim.js'
import { open_nested } from './nested.js'
import { set_cursor, install_hardware_cursor } from './cursor.js'
import { compose_and_present } from './compositor.js'
import { take_pending } from '../server/damage.js'
import { absolute_position } from '../server/windows.js'
import { extents } from '../server/regions.js'

const COALESCE_LIMIT = 16
const EINVAL = 22
const FALLBACK_REFRESH = 60
const IDLE_POLL_MS = 1000
const the_error = (error) => error

const apply_screen = (state, width, height, mmWidth, mmHeight) => {
  if (state?.screen !== undefined) {
    state.screen.width = width
    state.screen.height = height
    state.screen.mmWidth = mmWidth
    state.screen.mmHeight = mmHeight
  }
  const root = state?.resources?.get(state?.screen?.root)
  if (root !== undefined && root !== null) {
    root.width = width
    root.height = height
  }
  if (state?.input?.pointer !== undefined) {
    state.input.pointer.x = Math.min(state.input.pointer.x, width - 1)
    state.input.pointer.y = Math.min(state.input.pointer.y, height - 1)
  }
}
const deliver_xi = (state) => {
  const events = state.inputEvents ?? []
  state.inputEvents = []
  if (typeof state.xiDeliver !== 'function') return
  for (const event of events) state.xiDeliver(event)
}
const headless_display = (config, state) => {
  const width = config.width ?? 1280
  const height = config.height ?? 800
  const mmWidth = config.mmWidth ?? Math.round((width * 25.4) / 96)
  const mmHeight = config.mmHeight ?? Math.round((height * 25.4) / 96)
  const refresh = config.refresh > 0 ? config.refresh : FALLBACK_REFRESH
  apply_screen(state, width, height, mmWidth, mmHeight)
  const mode = { name: 'headless', clock: 0, hdisplay: width, vdisplay: height, vrefresh: refresh, flags: 0 }
  const display = {
    width,
    height,
    mmWidth,
    mmHeight,
    outputs: [{
      name: 'headless-0', id: 0, crtc: 0, width, height, x: 0, y: 0,
      mmWidth, mmHeight, connected: true, primary: true, mode,
    }],
    poll_fds: [],
    poll_timeout: () => 1000 / refresh,
    drain: async () => {},
    present: async () => null,
    flush_input: (target) => deliver_xi(target),
    close: async () => {},
  }
  state.backend = { ...(state.backend ?? {}), display, headless: true }
  set_cursor(state, 'default')
  return display
}
const output_record = (connector, chosen, mode) => ({
  name: connector.name,
  id: connector.id,
  crtc: connector.crtcId,
  width: connector.width,
  height: connector.height,
  x: 0,
  y: 0,
  mmWidth: connector.mmWidth,
  mmHeight: connector.mmHeight,
  connected: connector.connected,
  primary: connector === chosen,
  mode: connector === chosen ? mode : connector.mode,
})

const choose_output = (connectors, name) => {
  const connected = connectors.filter((connector) => connector.connected)
  if (name !== undefined) {
    const match = connected.find((connector) => connector.name === name)
    if (match !== undefined) return match
  }
  return connected[0] ?? null
}

const commit_plane = (target, fbId) => {
  const kms = target.backend.kms
  return set_crtc(target.backend.drmFd, {
    crtcId: kms.crtcId,
    fbId,
    connectors: [kms.connectorId],
    mode: kms.mode,
  })
}

const origin_of = (state, id) => {
  const record = state.resources.get(id)
  if (record === undefined || record === null || record.type !== 'window') return { x: 0, y: 0 }
  return absolute_position(state, record)
}

const pointer_of = (state) => {
  const pointer = state.input?.pointer
  return pointer === undefined ? null : { x: Math.round(pointer.x), y: Math.round(pointer.y) }
}

const drawable_damage = (state) => (state.pendingDamage?.length ?? 0) > 0

const cursor_damaged = (state) => {
  const pointer = pointer_of(state)
  if (pointer === null || state.cursorVisible === false) return false
  if (state.cursor === undefined || state.cursor === null) return false
  const previous = state.backend.cursorAt ?? null
  return previous === null || previous.x !== pointer.x || previous.y !== pointer.y
}

const refresh_of = (mode) => (mode?.vrefresh > 0 ? mode.vrefresh : FALLBACK_REFRESH)

const frame_period = (backend) => 1000 / refresh_of(backend.kms?.mode)

const remaining = (deadline, now) => Math.max(0, (deadline ?? 0) - now)

const cursor_rects = (state) => {
  const backend = state.backend
  const pointer = pointer_of(state)
  if (pointer === null) return []
  const previous = backend.cursorAt ?? null
  if (previous !== null && previous.x === pointer.x && previous.y === pointer.y) return []
  backend.cursorAt = pointer
  if (state.cursorVisible === false) return []
  const cursor = state.cursor
  if (cursor === undefined || cursor === null) return []
  const box = (x, y) => ({
    x: x - (cursor.hotspotX ?? 0),
    y: y - (cursor.hotspotY ?? 0),
    width: cursor.width ?? 0,
    height: cursor.height ?? 0,
  })
  return previous === null ? [box(pointer.x, pointer.y)] : [box(previous.x, previous.y), box(pointer.x, pointer.y)]
}

const clamp_rect = (state, rect) => {
  const x = Math.max(0, Math.floor(rect.x))
  const y = Math.max(0, Math.floor(rect.y))
  const right = Math.min(state.screen.width, Math.ceil(rect.x + rect.width))
  const bottom = Math.min(state.screen.height, Math.ceil(rect.y + rect.height))
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null
}

const coalesce = (rects) => {
  if (rects.length <= COALESCE_LIMIT) return rects
  const box = extents(rects)
  return box === null ? [] : [box]
}

const scanout_damage = (state) => {
  const pending = take_pending(state).map((entry) => {
    const origin = origin_of(state, entry.drawable)
    return { x: entry.x + origin.x, y: entry.y + origin.y, width: entry.width, height: entry.height }
  })
  const rects = [...pending, ...cursor_rects(state)].map((rect) => clamp_rect(state, rect)).filter((rect) => rect !== null)
  return coalesce(rects)
}

const copy_rects = async (target, buffer, rects) => {
  const backend = target.backend
  const shadow = backend.scanoutShadow
  const pitch = buffer.dumb.pitch
  for (const rect of rects) {
    const pixels = await Promise.resolve(backend.renderer.readback(backend.scanoutImage, rect)).catch(the_error)
    if (pixels instanceof Error) return pixels
    const row = rect.width * 4
    for (let index = 0; index < rect.height; index++) {
      shadow.set(pixels.subarray(index * row, (index + 1) * row), (rect.y + index) * pitch + rect.x * 4)
    }
  }
  return write_dumb_full(buffer.dumb, shadow)
}

const use_flip_path = (backend, path, message) => {
  if (backend.flipPath === path) return
  backend.flipPath = path
  console.log(message)
}

const first_frame = async (target) => {
  const backend = target.backend
  const kms = backend.kms
  const buffer = backend.buffers[0]
  take_pending(target)
  const rect = { x: 0, y: 0, width: kms.width, height: kms.height }
  const copied = await copy_rects(target, buffer, [rect])
  if (copied instanceof Error) return copied
  const committed = await commit_plane(target, buffer.fbId).catch(the_error)
  if (committed instanceof Error) return committed
  backend.frontIndex = 0
  backend.kms.fbId = buffer.fbId
  backend.modeSet = true
  backend.cursorAt = pointer_of(target)
  console.log(`DOMINUX_MARKER: SETCRTC initial crtc=${kms.crtcId} fb=${buffer.fbId}`)
  return null
}

const flip_to = async (target, index) => {
  const backend = target.backend
  const kms = backend.kms
  const front = backend.buffers[index].fbId
  const result = await page_flip(backend.drmFd, kms.crtcId, front)
  if (result.ok === true) {
    backend.flipPending = true
    backend.flipIndex = index
    use_flip_path(backend, 'page_flip', `DOMINUX_MARKER: PAGE_FLIP crtc=${kms.crtcId} fb=${front}`)
    return null
  }
  if (result.errno === EINVAL) {
    const atomic = await atomic_flip(backend.drmFd, {
      crtcId: kms.crtcId,
      planeId: kms.planeId,
      fbId: front,
      width: kms.width,
      height: kms.height,
    }).catch(the_error)
    if (!(atomic instanceof Error) && atomic.ok === true) {
      backend.flipPending = true
      backend.flipIndex = index
      use_flip_path(backend, 'atomic', `DOMINUX_MARKER: FLIP_PATH atomic crtc=${kms.crtcId} fb=${front}`)
      return null
    }
    const committed = await commit_plane(target, front).catch(the_error)
    if (committed instanceof Error) return committed
    backend.frontIndex = index
    backend.flipFallbacks = (backend.flipFallbacks ?? 0) + 1
    use_flip_path(backend, 'setcrtc', `DOMINUX_MARKER: FLIP_FALLBACK SETCRTC crtc=${kms.crtcId} errno=${result.errno} ${result.message}`)
    return null
  }
  return new Error(`dominux: PAGE_FLIP crtc=${kms.crtcId}: ${result.message}`)
}

const present_cpu = async (target) => {
  const backend = target.backend
  if (backend.flipPending === true) return null
  if (backend.modeSet !== true) return first_frame(target)
  const rects = scanout_damage(target)
  if (rects.length === 0) return null
  const index = 1 - backend.frontIndex
  const copied = await copy_rects(target, backend.buffers[index], rects)
  if (copied instanceof Error) return copied
  return flip_to(target, index)
}

const present_prime = async (target) => {
  const backend = target.backend
  const kms = backend.kms
  if (backend.modeSet !== true) {
    take_pending(target)
    const committed = await commit_plane(target, kms.fbId).catch(the_error)
    if (committed instanceof Error) return committed
    backend.modeSet = true
    backend.cursorAt = pointer_of(target)
    console.log(`DOMINUX_MARKER: SETCRTC initial crtc=${kms.crtcId} fb=${kms.fbId}`)
    return null
  }
  const rects = scanout_damage(target)
  if (rects.length === 0) return null
  return commit_plane(target, kms.fbId).catch(the_error)
}

const complete_flip = (target, flip) => {
  const backend = target.backend
  target.frame = flip.frame
  if (backend.flipIndex !== null && backend.flipIndex !== undefined) {
    backend.frontIndex = backend.flipIndex
    backend.flipIndex = null
  }
  backend.flipPending = false
  backend.nextFrameAt = Date.now()
  backend.flipCount = (backend.flipCount ?? 0) + 1
  console.log(`DOMINUX_MARKER: FLIP ${flip.frame}`)
}

const unmapped = async (shim, backend) => {
  for (const buffer of backend.buffers ?? []) await shim.munmap(buffer.dumb.mapPtr, buffer.dumb.size)
}

// Compose every tick: copy_rects reads back the renderer's scanout, so the
// tick's queued draw ops must be flushed before damage is consumed. present_cpu
// still refuses to flip unless a damage rectangle survived.
const present_kms = async (target) => {
  const backend = target.backend
  if (backend.flipPending === true) return null
  const renderer = backend.renderer
  if (renderer === null || renderer === undefined) return null
  if (backend.modeSet !== true && !drawable_damage(target)) return null
  const now = Date.now()
  const result = await compose_and_present(target)
  if (!(result instanceof Error)) backend.nextFrameAt = now + frame_period(backend)
  return result
}

const kms_timeout = (target, now) => {
  const backend = target.backend
  if (backend.flipPending === true) return remaining(backend.nextFrameAt, now)
  if (backend.modeSet !== true) return drawable_damage(target) ? 0 : IDLE_POLL_MS
  if (!drawable_damage(target) && !cursor_damaged(target)) return IDLE_POLL_MS
  return remaining(backend.nextFrameAt, now)
}

export const open_display = async (config = {}, state) => {
  if (config.nested === true) {
    const display = await open_nested(config, state)
    apply_screen(state, display.width, display.height, display.mmWidth, display.mmHeight)
    return display
  }
  if (config.allowHeadless === true) return headless_display(config, state)
  if (config.card === undefined) {
    throw new Error('dominux: config.card is unset and config.allowHeadless is not true')
  }
  const drm = await open_drm(config.card)
  const chosen = choose_output(drm.connectors, config.output)
  if (chosen === null) throw new Error(`dominux: ${config.card} has no connected output`)
  const mode = pick_mode(chosen)
  if (mode === null) throw new Error(`dominux: connector ${chosen.name} reports no modes`)
  const crtcId = chosen.crtcId !== 0 ? chosen.crtcId : drm.resources.crtcs[0]
  if (crtcId === undefined) throw new Error(`dominux: ${config.card} has no CRTC`)
  const plane = await find_primary_plane(drm.fd, drm.resources, crtcId)
  if (plane === null) throw new Error(`dominux: CRTC ${crtcId} has no primary plane`)
  const cursorPlane = await find_cursor_plane(drm.fd, drm.resources, crtcId)
  const vulkan = await create_vulkan({ enableValidation: config.validation === true })
  const renderer = await create_renderer(vulkan)
  const forceCpu = config.scanout === 'cpu'
  let scanoutImage = null
  let exportImage = null
  if (!forceCpu) {
    const exported = await create_scanout_image(vulkan, mode.hdisplay, mode.vdisplay, DRM_FORMAT_XRGB8888).catch(the_error)
    if (!(exported instanceof Error)) {
      exportImage = exported
      scanoutImage = renderer.image(mode.hdisplay, mode.vdisplay)
    } else {
      console.error(`dominux: dmabuf scanout unavailable: ${exported.message}`)
    }
  }
  const canPrime = exportImage !== null
  if (scanoutImage === null) scanoutImage = renderer.image(mode.hdisplay, mode.vdisplay)
  let fbId = 0
  if (canPrime) {
    const gemHandle = await prime_fd_to_handle(drm.fd, exportImage.fd)
    fbId = await add_fb2(
      drm.fd,
      { handle: gemHandle, pitch: exportImage.stride },
      mode.hdisplay,
      mode.vdisplay,
      DRM_FORMAT_XRGB8888,
      DRM_FORMAT_MOD_LINEAR,
    )
  }
  const found = await plane_modifiers(drm.fd, plane.properties).catch(the_error)
  const planeModifiers = found instanceof Error ? [] : found
  const cpuScanout = forceCpu || !canPrime
  const buffers = cpuScanout ? await create_scanout_buffers(drm.fd, mode.hdisplay, mode.vdisplay) : null
  const scanoutShadow = buffers === null ? null : new Uint8Array(buffers[0].dumb.pitch * mode.vdisplay)
  if (buffers !== null) fbId = buffers[0].fbId
  const modeId = await create_mode_blob(drm.fd, mode)
  const mmWidth = chosen.mmWidth > 0 ? chosen.mmWidth : Math.round((mode.hdisplay * 25.4) / 96)
  const mmHeight = chosen.mmHeight > 0 ? chosen.mmHeight : Math.round((mode.vdisplay * 25.4) / 96)
  apply_screen(state, mode.hdisplay, mode.vdisplay, mmWidth, mmHeight)
  const input = await open_input({ screenWidth: mode.hdisplay, screenHeight: mode.vdisplay })
  const shim = await load_shim()
  const outputs = drm.connectors.map((connector) => output_record(connector, chosen, mode))
  const display = {
    width: mode.hdisplay,
    height: mode.vdisplay,
    mmWidth,
    mmHeight,
    outputs,
    poll_fds: [
      { fd: drm.fd, kind: 'drm' },
      ...input.fds.map((entry) => ({ fd: entry.fd, kind: 'input' })),
    ],
    drain: async (target) => {
      let flips = 0
      while (flips < 8) {
        const flip = await wait_page_flip(target.backend.drmFd)
        if (flip === null) break
        complete_flip(target, flip)
        flips += 1
      }
      target.inputEvents = await input.drain(target)
      await target.backend.syncCursor?.()
    },
    present: (target) => present_kms(target),
    poll_timeout: (target, now) => kms_timeout(target, now),
    flush_input: (target) => deliver_xi(target),
    close: async () => {
      await input.close()
      if (exportImage !== null && Number.isInteger(exportImage.fd) && exportImage.fd >= 0) await shim.close(exportImage.fd)
      await unmapped(shim, state.backend)
      await renderer.destroy()
      await vulkan.destroy()
      await shim.close(drm.fd)
    },
  }
  const kms = {
    crtcId,
    planeId: plane.id,
    cursorPlaneId: cursorPlane?.id ?? 0,
    modeId,
    connectorId: chosen.id,
    mode,
    width: mode.hdisplay,
    height: mode.vdisplay,
    fbId,
  }
  state.backend = {
    ...(state.backend ?? {}),
    display,
    vulkan,
    renderer,
    scanoutImage,
    exportImage,
    headless: false,
    drmFd: drm.fd,
    kms,
    cpuScanout,
    buffers,
    scanoutShadow,
    frontIndex: 0,
    flipPending: false,
    flipIndex: null,
    flipCount: 0,
    flipFallbacks: 0,
    flipPath: null,
    modeSet: false,
    nextFrameAt: 0,
    cursorAt: null,
    cursorInHardware: false,
    planeModifiers,
    scanoutModifier: planeModifiers[0] ?? DRM_FORMAT_MOD_LINEAR,
    scanoutModifierApplied: false,
  }
  state.backend.presentScanout = cpuScanout ? present_cpu : present_prime
  console.log(`DOMINUX_MARKER: SCANOUT ${cpuScanout ? 'cpu' : 'prime'}`)
  if (canPrime) {
    console.log(`dominux: scanout uses the prime fd path with a linear transfer; requested modifier ${DRM_FORMAT_MOD_LINEAR}`)
  }
  install_hardware_cursor(state, cursorPlane)
  set_cursor(state, 'default')
  return display
}
