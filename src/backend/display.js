// display — the integration contract main.js drives: KMS + Vulkan + evdev, or a
// headless screen with no fds. Startup failures reject with the original Error.

import {
  open_drm,
  pick_mode,
  find_primary_plane,
  create_mode_blob,
  add_fb2,
  prime_fd_to_handle,
  atomic_commit,
  wait_page_flip,
  DRM_FORMAT_XRGB8888,
  DRM_FORMAT_MOD_LINEAR,
} from './drm.js'
import { create_vulkan, create_scanout_image, fill_rects, present as vulkan_present } from './vulkan.js'
import { open_input } from './evdev.js'
import { take_dirty } from './framebuffer.js'
import { load_shim } from './shim.js'
import { set_cursor } from './cursor.js'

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
  const scanoutImage = await create_scanout_image(vulkan, mode.hdisplay, mode.vdisplay, DRM_FORMAT_XRGB8888)
  if (scanoutImage instanceof Error) throw scanoutImage
  const gemHandle = await prime_fd_to_handle(drm.fd, scanoutImage.fd)
  const fbId = await add_fb2(
    drm.fd,
    { handle: gemHandle, pitch: scanoutImage.stride },
    mode.hdisplay,
    mode.vdisplay,
    DRM_FORMAT_XRGB8888,
    DRM_FORMAT_MOD_LINEAR,
  )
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
        const flip = await wait_page_flip(drm.fd)
        if (flip === null) break
        target.frame = flip.frame
        flips += 1
      }
      target.inputEvents = await input.drain(target)
    },
    present: async (target) => {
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
      return atomic_commit(drm.fd, {
        crtcId,
        planeId: plane.id,
        fbId,
        x: 0,
        y: 0,
        modeId,
        connectors: [chosen.id],
        width: mode.hdisplay,
        height: mode.vdisplay,
      })
    },
    flush_input: (target) => deliver_xi(target),
    close: async () => {
      await input.close()
      await shim.close(scanoutImage.fd)
      await vulkan.destroy()
      await shim.close(drm.fd)
    },
  }
  state.backend = { ...(state.backend ?? {}), display, vulkan, scanoutImage, headless: false }
  set_cursor(state, 'default')
  return display
}
