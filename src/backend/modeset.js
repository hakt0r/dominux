// modeset — apply a RandR configuration to the single output the session scans.
// Every other output stays enumerable; selecting it moves the CRTC, plane and
// scanout buffers to that connector.

import {
  add_fb2,
  create_mode_blob,
  create_scanout_buffers,
  cursor_max_size,
  disable_crtc,
  find_cursor_plane,
  find_primary_plane,
  gem_close,
  pick_mode,
  prime_fd_to_handle,
  refresh_drm,
  rm_fb,
  set_crtc,
  DRM_FORMAT_MOD_LINEAR,
  DRM_FORMAT_XRGB8888,
} from './drm.js'
import { create_scanout_image } from './vulkan.js'
import { create_scanout_targets, dispose_scanout_targets } from './scanout-targets.js'
import { load_shim } from './shim.js'
import { install_hardware_cursor } from './cursor.js'
import { notify_screen_change } from 'rt:x11/server/ext/randr.js'
import { carry_damage } from '../server/damage-frame.js'
import { merge_outputs } from './outputs.js'

const FAILED = Object.freeze({ ok: false, status: 3 })
const SUCCESS = Object.freeze({ ok: true, status: 0 })
const EXPORT_BUFFERS = 3
const the_error = (error) => error

const apply_screen = (state, mode, output) => {
  const mmWidth = output.mmWidth > 0 ? output.mmWidth : Math.round((mode.hdisplay * 25.4) / 96)
  const mmHeight = output.mmHeight > 0 ? output.mmHeight : Math.round((mode.vdisplay * 25.4) / 96)
  state.screen.width = mode.hdisplay
  state.screen.height = mode.vdisplay
  state.screen.mmWidth = mmWidth
  state.screen.mmHeight = mmHeight
  const root = state.resources?.get(state.screen.root)
  if (root !== undefined && root !== null) {
    root.width = mode.hdisplay
    root.height = mode.vdisplay
  }
  if (state.input?.pointer !== undefined) {
    state.input.pointer.x = Math.min(state.input.pointer.x, mode.hdisplay - 1)
    state.input.pointer.y = Math.min(state.input.pointer.y, mode.vdisplay - 1)
  }
}

const bind_root_scanout = (state, image) => {
  const root = state.resources?.get(state.screen.root)
  if (root === undefined || root === null || image === null) return
  image.opaque = root.depth !== 32
  root.image = image
  root.imageWidth = state.screen.width
  root.imageHeight = state.screen.height
}

const reset_flip = (backend) => {
  backend.flipPending = false
  backend.flipIndex = null
  backend.primeFlipTo = null
  backend.primeStaged = null
  backend.primeAwait = null
  backend.primeAwaitAt = 0
  backend.direct = null
  backend.directQueue = []
  backend.directPending = false
  backend.outputOff = false
  backend.nextFrameAt = 0
  backend.flipIssuedAt = 0
}

const release_buffers = async (fd, buffers) => {
  if (buffers === null || buffers === undefined) return null
  const shim = await load_shim()
  for (const buffer of buffers) {
    await shim.munmap(buffer.dumb.mapPtr, buffer.dumb.size).catch(the_error)
    await rm_fb(fd, buffer.fbId).catch(the_error)
    await gem_close(fd, buffer.dumb.handle).catch(the_error)
  }
  return null
}

const release_framebuffers = async (fd, fbs) => {
  for (const fbId of fbs ?? []) await rm_fb(fd, fbId).catch(the_error)
  return null
}

const close_images = async (images) => {
  if (images === null || images === undefined) return null
  const shim = await load_shim()
  for (const image of images) {
    if (Number.isInteger(image.fd) && image.fd >= 0) await shim.close(image.fd).catch(the_error)
  }
  return null
}

const create_export_images = async (vulkan, mode) => {
  const images = []
  for (let index = 0; index < EXPORT_BUFFERS; index++) {
    const image = await create_scanout_image(vulkan, mode.hdisplay, mode.vdisplay, DRM_FORMAT_XRGB8888).catch(the_error)
    if (image instanceof Error) {
      await close_images(images)
      return image
    }
    images.push(image)
  }
  return images
}

const export_framebuffers = async (fd, images) => {
  const fbs = []
  for (const image of images) {
    const handle = await prime_fd_to_handle(fd, image.fd)
    fbs.push(await add_fb2(fd, { handle, pitch: image.stride }, image.width, image.height,
      DRM_FORMAT_XRGB8888, DRM_FORMAT_MOD_LINEAR))
  }
  return fbs
}

const allocate_cpu = async (backend, fd, mode) => {
  const buffers = await create_scanout_buffers(fd, mode.hdisplay, mode.vdisplay)
  const image = backend.renderer.image(mode.hdisplay, mode.vdisplay)
  return {
    buffers,
    image,
    shadow: new Uint8Array(buffers[0].dumb.pitch * mode.vdisplay),
    fbId: buffers[0].fbId,
    discard: async () => {
      await release_buffers(fd, buffers)
      backend.renderer.free_image?.(image)
    },
  }
}

const allocate_prime = async (backend, fd, mode) => {
  const targets = await create_scanout_targets({ fd }, backend.vulkan, mode.hdisplay, mode.vdisplay, EXPORT_BUFFERS).catch(the_error)
  let images = null
  let fbs = null
  if (!(targets instanceof Error) && targets !== null) {
    images = targets.images
    fbs = targets.fbs
  } else {
    images = await create_export_images(backend.vulkan, mode)
    if (images instanceof Error) return images
    fbs = await export_framebuffers(fd, images).catch(the_error)
    if (fbs instanceof Error) {
      await close_images(images)
      return fbs
    }
  }
  const image = backend.renderer.image(mode.hdisplay, mode.vdisplay)
  const targetsRef = { images, fbs }
  return {
    exportImages: images,
    exportFbs: fbs,
    primeMissed: images.map(() => []),
    image,
    fbId: fbs[0],
    dispose: (oldFd) => dispose_scanout_targets(oldFd, targetsRef.images, targetsRef.fbs, backend.renderer),
    discard: async () => {
      await dispose_scanout_targets(fd, images, fbs, backend.renderer)
      backend.renderer.free_image?.(image)
    },
  }
}

const allocate_scanout = (backend, fd, mode) =>
  backend.cpuScanout === true ? allocate_cpu(backend, fd, mode) : allocate_prime(backend, fd, mode)

const release_previous = async (backend, old_fd, previous) => {
  if (previous === null || previous === undefined) return null
  if (backend.cpuScanout === true) await release_buffers(old_fd, previous.buffers)
  else if (typeof previous.dispose === 'function') await previous.dispose(old_fd)
  else {
    await close_images(previous.exportImages)
    await release_framebuffers(old_fd, previous.exportFbs)
  }
  if (previous.image !== null && previous.image !== undefined) backend.renderer.free_image?.(previous.image)
  return null
}

const raw_mode = (target, wanted) => {
  const modes = target.modes ?? []
  if (wanted === null || wanted === undefined) return pick_mode({ modes })
  return modes.find((mode) => mode.name === wanted.name) ??
    modes.find((mode) => mode.hdisplay === wanted.width && mode.vdisplay === wanted.height) ?? null
}

const same_mode = (left, right) =>
  left !== null && left !== undefined && right !== null && right !== undefined &&
  left.hdisplay === right.hdisplay && left.vdisplay === right.vdisplay &&
  left.vrefresh === right.vrefresh && left.name === right.name

const mark_active = (records, target, mode) => {
  for (const record of records) {
    record.active = false
    if (record.id !== target.id) record.mode = null
  }
  target.active = true
  target.mode = mode
  target.width = mode.hdisplay
  target.height = mode.vdisplay
}

const record_of = (state, change) => {
  const records = state.backend?.outputs ?? []
  if (change.outputId !== undefined && change.outputId > 0) {
    return records.find((record) => record.id === change.outputId) ?? null
  }
  return records.find((record) => record.crtc === change.crtc) ?? null
}

const turn_off = async (state, target) => {
  const backend = state.backend
  if (target.active !== true) {
    target.active = false
    target.mode = null
    return SUCCESS
  }
  if (backend.kms !== null && backend.kms !== undefined) {
    const disabled = await disable_crtc(backend.drmFd, {
      crtcId: backend.kms.crtcId,
      connectors: [backend.kms.connectorId],
    }).catch(the_error)
    if (disabled instanceof Error) return FAILED
  }
  reset_flip(backend)
  backend.modeSet = false
  backend.outputOff = true
  for (const record of backend.outputs ?? []) {
    record.active = false
    record.mode = null
  }
  state.flushRequested = true
  return SUCCESS
}

const disable_previous = async (old_kms, old_fd, target, crtc_id) => {
  if (old_kms === null || old_kms === undefined) return null
  if (old_kms.cardIndex === target.cardIndex && old_kms.crtcId === crtc_id) return null
  await disable_crtc(old_fd, { crtcId: old_kms.crtcId, connectors: [old_kms.connectorId] }).catch(the_error)
  return null
}

const switch_output = async (state, target, mode, change) => {
  const backend = state.backend
  const card = backend.drms?.get(target.cardIndex) ?? null
  if (card === null) return FAILED
  if (target.connected !== true) return FAILED
  const resources = card.drm.resources
  const crtcId = target.drmCrtcId > 0 ? target.drmCrtcId : resources.crtcs[0] ?? 0
  if (crtcId === 0) return FAILED
  const plane = await find_primary_plane(card.drm.fd, resources, crtcId).catch(the_error)
  if (plane === null || plane instanceof Error) return FAILED
  const cursorPlane = await find_cursor_plane(card.drm.fd, resources, crtcId).catch(the_error)
  const cursorCaps = await cursor_max_size(card.drm.fd).catch(the_error)
  const oldKms = backend.kms
  const oldFd = backend.drmFd
  if (oldKms !== null && oldKms !== undefined && oldKms.cardIndex === target.cardIndex &&
      oldKms.crtcId === crtcId && oldKms.connectorId === target.connectorId &&
      same_mode(oldKms.mode, mode) && backend.outputOff !== true) {
    mark_active(backend.outputs ?? [], target, mode)
    apply_screen(state, mode, target)
    backend.modeSet = true
    return SUCCESS
  }
  reset_flip(backend)
  const modeId = await create_mode_blob(card.drm.fd, mode).catch(the_error)
  if (modeId instanceof Error) return FAILED
  const previous = {
    buffers: backend.buffers,
    image: backend.scanoutImage,
    exportImages: backend.exportImages,
    exportFbs: backend.exportFbs,
    dispose: backend.disposeScanout ?? null,
  }
  const next = await allocate_scanout(backend, card.drm.fd, mode).catch(the_error)
  if (next === null || next instanceof Error) return FAILED
  const kms = {
    cardIndex: target.cardIndex,
    crtcId,
    planeId: plane.id,
    cursorPlaneId: cursorPlane?.id ?? 0,
    modeId,
    connectorId: target.connectorId,
    mode,
    width: mode.hdisplay,
    height: mode.vdisplay,
    fbId: next.fbId,
  }
  const committed = await set_crtc(card.drm.fd, {
    crtcId,
    fbId: next.fbId,
    connectors: [target.connectorId],
    mode,
  }).catch(the_error)
  if (committed instanceof Error) {
    await next.discard()
    return FAILED
  }
  await disable_previous(oldKms, oldFd, target, crtcId)
  await release_previous(backend, oldFd, previous)
  backend.drmFd = card.drm.fd
  backend.cardPath = card.path
  backend.kms = kms
  backend.buffers = next.buffers ?? backend.buffers
  backend.scanoutShadow = next.shadow ?? backend.scanoutShadow
  backend.exportImages = next.exportImages ?? backend.exportImages
  backend.exportFbs = next.exportFbs ?? backend.exportFbs
  if (typeof next.dispose === 'function') backend.disposeScanout = next.dispose
  backend.primeMissed = next.primeMissed ?? backend.primeMissed
  backend.scanoutImage = next.image
  backend.scanoutFb = next.fbId
  backend.frontIndex = 0
  backend.primeFront = 0
  backend.primeBack = 0
  apply_screen(state, mode, target)
  bind_root_scanout(state, backend.scanoutImage)
  const planeForCursor = cursorPlane instanceof Error ? null : cursorPlane
  install_hardware_cursor(state, planeForCursor, cursorCaps instanceof Error ? {} : cursorCaps)
  backend.modeSet = true
  mark_active(backend.outputs ?? [], target, mode)
  if (change.primary === true) state.randrPrimary = target.id
  state.backend.sceneBoxes = null
  state.backend.sceneScratch = null
  carry_damage(state, [{ x: 0, y: 0, width: mode.hdisplay, height: mode.vdisplay }])
  state.flushRequested = true
  return SUCCESS
}

/** Apply one SetCrtcConfig request. `change` carries the target output, the
 * requested mode (null means the mode id was None), and the disable flag. */
export const randr_configure = (state, change) => {
  if (state.backend === null || state.backend === undefined) return FAILED
  const target = record_of(state, change)
  if (target === null) return FAILED
  if (change.off === true) return turn_off(state, target)
  const mode = raw_mode(target, change.mode)
  if (mode === null || mode === undefined) return FAILED
  return switch_output(state, target, mode, change)
}

const RESCAN_MIN_MS = 5000

const signature = (records) =>
  records.map((record) => [
    record.cardIndex, record.id, record.name, record.connected ? 1 : 0,
    record.crtc, record.modes?.length ?? 0,
  ].join(':')).sort().join('|')

/** Re-read the driven card's connectors so a hotplugged monitor appears.
 * Only that card is touched: another card's DRM node may be wedged, and this
 * runs on the server loop, where a blocking ioctl freezes every client. */
export const randr_rescan = async (state) => {
  const backend = state.backend
  if (backend === null || backend === undefined || !Array.isArray(backend.outputs)) return false
  const now = Date.now()
  if (state.randrRescanAt !== undefined && now - state.randrRescanAt < RESCAN_MIN_MS) return false
  state.randrRescanAt = now
  const index = backend.kms?.cardIndex ?? 0
  const card = backend.drms?.get(index) ?? null
  if (card === null) return false
  const drm = await refresh_drm(card.drm).catch(the_error)
  if (drm instanceof Error) return false
  const cards = [...(backend.drms?.values() ?? [])].map((entry) => entry.index === index ? { ...entry, drm } : entry)
  const chosen = backend.kms === null || backend.kms === undefined ? null : {
    cardIndex: backend.kms.cardIndex,
    connectorId: backend.kms.connectorId,
    mode: backend.kms.mode,
    crtcId: backend.kms.crtcId,
  }
  const outputs = merge_outputs(cards, chosen)
  backend.drms = new Map(cards.map((entry) => [entry.index, entry]))
  if (signature(outputs) === signature(backend.outputs)) return false
  backend.outputs.splice(0, backend.outputs.length, ...outputs)
  if (backend.display !== undefined && backend.display !== null) backend.display.outputs = backend.outputs
  notify_screen_change(state)
  return true
}
