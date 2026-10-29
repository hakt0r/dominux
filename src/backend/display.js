// display — the integration contract main.js drives: KMS + Vulkan + evdev, or a
// headless screen with no fds. Startup failures reject with the original Error.

import {
  open_drm,
  pick_mode,
  find_primary_plane,
  create_mode_blob,
  create_dumb,
  add_fb2,
  prime_fd_to_handle,
  set_crtc,
  atomic_commit,
  wait_page_flip,
  DRM_FORMAT_XRGB8888,
  DRM_FORMAT_MOD_LINEAR,
} from './drm.js'
import { create_vulkan, create_scanout_image, fill_rects, present as vulkan_present } from './vulkan.js'
import { create_renderer } from './vk/renderer.js'
import { open_input } from './evdev.js'
import { take_dirty } from './framebuffer.js'
import { load_shim } from './shim.js'
import { set_cursor } from './cursor.js'
import { compose_and_present } from './compositor.js'

const DUMB_BPP = 32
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
  apply_screen(state, width, height, mmWidth, mmHeight)
  const mode = { name: 'headless', clock: 0, hdisplay: width, vdisplay: height, vrefresh: 60, flags: 0 }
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
const dumb_fb = async (target) => {
  const backend = target.backend
  if (backend.dumb !== undefined && backend.dumb !== null) return backend.dumb.fbId
  const kms = backend.kms
  const created = await create_dumb(backend.drmFd, kms.width, kms.height, DUMB_BPP)
  const fbId = await add_fb2(backend.drmFd, created, kms.width, kms.height, DRM_FORMAT_XRGB8888, DRM_FORMAT_MOD_LINEAR)
  backend.dumb = { ...created, fbId }
  return fbId
}
const copy_scanout = async (target) => {
  const backend = target.backend
  const kms = backend.kms
  const fbId = await dumb_fb(target).catch(the_error)
  if (fbId instanceof Error) return fbId
  const pixels = await Promise.resolve(backend.renderer.readback(backend.scanoutImage, { x: 0, y: 0, width: kms.width, height: kms.height })).catch(the_error)
  if (pixels instanceof Error || pixels === null || pixels === undefined) return pixels instanceof Error ? pixels : null
  const shim = await load_shim()
  const dumb = backend.dumb
  const row = kms.width * 4
  if (dumb.pitch === row) {
    await shim.write_bytes(dumb.mapPtr, pixels)
  } else {
    const padded = new Uint8Array(dumb.pitch * kms.height)
    for (let y = 0; y < kms.height; y++) padded.set(pixels.subarray(y * row, (y + 1) * row), y * dumb.pitch)
    await shim.write_bytes(dumb.mapPtr, padded)
  }
  return commit_plane(target, fbId)
}
const present_scanout = (target) => {
  if (target.backend.cpuScanout === true) return copy_scanout(target)
  return commit_plane(target, target.backend.kms.fbId)
}
export const open_display = async (config = {}, state) => {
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
  const vulkan = await create_vulkan({ enableValidation: config.validation === true })
  const renderer = await create_renderer(vulkan)
  const forceCpu = config.scanout === 'cpu'
  let scanoutImage = null
  if (!forceCpu) {
    const exported = await create_scanout_image(vulkan, mode.hdisplay, mode.vdisplay, DRM_FORMAT_XRGB8888)
    if (!(exported instanceof Error)) scanoutImage = exported
  }
  const canPrime = scanoutImage !== null && Number.isInteger(scanoutImage.fd) && scanoutImage.fd >= 0
  if (scanoutImage === null) scanoutImage = renderer.image(mode.hdisplay, mode.vdisplay)
  let fbId = 0
  if (canPrime) {
    const gemHandle = await prime_fd_to_handle(drm.fd, scanoutImage.fd)
    fbId = await add_fb2(
      drm.fd,
      { handle: gemHandle, pitch: scanoutImage.stride },
      mode.hdisplay,
      mode.vdisplay,
      DRM_FORMAT_XRGB8888,
      DRM_FORMAT_MOD_LINEAR,
    )
  }
  const modeId = await create_mode_blob(drm.fd, mode)
  const mmWidth = chosen.mmWidth > 0 ? chosen.mmWidth : Math.round((mode.hdisplay * 25.4) / 96)
  const mmHeight = chosen.mmHeight > 0 ? chosen.mmHeight : Math.round((mode.vdisplay * 25.4) / 96)
  apply_screen(state, mode.hdisplay, mode.vdisplay, mmWidth, mmHeight)
  const input = await open_input({ screenWidth: mode.hdisplay, screenHeight: mode.vdisplay })
  const shim = await load_shim()
  const outputs = drm.connectors.map((connector) => output_record(connector, chosen, mode))
  const legacy_present = async (target) => {
    const dirty = take_dirty(target)
    let rects = [...dirty.values()].flat()
    if (rects.length === 0 && (target.frame ?? 0) === 0) {
      rects = [{ x: 0, y: 0, width: mode.hdisplay, height: mode.vdisplay }]
    }
    if (rects.length === 0) return null
    const filled = fill_rects(target, rects.map((rect) => ({ rect, color: 0xff000000 })))
    if (filled instanceof Error) return filled
    const rendered = await vulkan_present(target)
    if (rendered instanceof Error) return rendered
    return commit_plane(target, target.backend.kms.fbId)
  }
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
        const flip = await wait_page_flip(drm.fd)
        if (flip === null) break
        target.frame = flip.frame
        flips += 1
      }
      target.inputEvents = await input.drain(target)
    },
    present: async (target) => {
      const renderer = target.backend?.renderer
      if (renderer === null || renderer === undefined) return legacy_present(target)
      return compose_and_present(target)
    },
    flush_input: (target) => deliver_xi(target),
    close: async () => {
      await input.close()
      if (Number.isInteger(scanoutImage.fd) && scanoutImage.fd >= 0) await shim.close(scanoutImage.fd)
      await renderer.destroy()
      await vulkan.destroy()
      await shim.close(drm.fd)
    },
  }
  const kms = {
    crtcId,
    planeId: plane.id,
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
    headless: false,
    drmFd: drm.fd,
    kms,
    cpuScanout: forceCpu || !canPrime,
  }
  state.backend.presentScanout = present_scanout
  set_cursor(state, 'default')
  return display
}
