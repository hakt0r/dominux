// head-scanout — per-head KMS plane, mode blob and scanout buffer allocation.
// Every ioctl and Vulkan call goes through an injectable ops record so tests
// can drive configure with fake KMS.

import {
  add_fb2,
  create_mode_blob,
  create_scanout_buffers,
  cursor_max_size,
  destroy_mode_blob,
  disable_crtc,
  find_cursor_plane,
  find_primary_plane,
  gem_close,
  prime_fd_to_handle,
  refresh_drm,
  rm_fb,
  set_crtc,
  write_dumb_full,
} from './drm.js'
import { create_scanout_image } from './vulkan.js'
import { create_scanout_targets, dispose_scanout_targets } from './scanout-targets.js'
import { load_shim } from './shim.js'
import { namespaced_id } from './outputs.js'
import { allocate_prime } from './head-prime.js'
import { mode_width, mode_height } from './head-model.js'

export { mode_width, mode_height } from './head-model.js'

const the_error = (error) => error

const close_fd = async (shim, fd) => {
  if (Number.isInteger(fd) && fd >= 0) await shim.close(fd).catch(the_error)
  return null
}

const release_buffers = async (fd, buffers) => {
  if (!Array.isArray(buffers)) return null
  const shim = await load_shim()
  for (const buffer of buffers) {
    await shim.munmap(buffer.dumb.mapPtr, buffer.dumb.size).catch(the_error)
    await rm_fb(fd, buffer.fbId).catch(the_error)
    await gem_close(fd, buffer.dumb.handle).catch(the_error)
  }
  return null
}

export const default_scanout_ops = {
  find_primary_plane,
  find_cursor_plane,
  cursor_max_size,
  create_mode_blob,
  destroy_mode_blob,
  set_crtc,
  disable_crtc,
  create_scanout_targets: (fd, vulkan, width, height, count) =>
    create_scanout_targets({ fd }, vulkan, width, height, count),
  dispose_scanout_targets: (fd, images, fbs, renderer) =>
    dispose_scanout_targets(fd, images, fbs, renderer),
  create_scanout_image,
  prime_fd_to_handle,
  add_fb2,
  create_scanout_buffers,
  release_buffers,
  write_dumb_full,
  refresh_drm,
  close_fd,
}

export const merge_ops = (overrides = {}) => ({ ...default_scanout_ops, ...(overrides ?? {}) })

const allocate_cpu = async (backend, fd, mode, dedicated, ops) => {
  const width = mode_width(mode)
  const height = mode_height(mode)
  const buffers = await Promise.resolve().then(() => ops.create_scanout_buffers(fd, width, height)).catch(the_error)
  if (buffers instanceof Error || !Array.isArray(buffers) || buffers.length === 0) {
    return buffers instanceof Error ? buffers : new Error('dominux: cpu scanout buffers unavailable')
  }
  const image = typeof backend.renderer?.image === 'function' ? backend.renderer.image(width, height) : null
  if (image instanceof Error) {
    await ops.release_buffers(fd, buffers).catch(the_error)
    return image
  }
  return {
    cpuScanout: true,
    buffers,
    shadow: new Uint8Array(buffers[0].dumb.pitch * height),
    image: image ?? null,
    ownsImage: dedicated === true && image !== null && image !== undefined,
    exportImages: null,
    exportFbs: null,
    primeMissed: null,
    fbId: buffers[0].fbId,
  }
}

export const allocate_scanout = async (backend, fd, mode, options = {}) => {
  const ops = options.ops ?? default_scanout_ops
  const dedicated = options.dedicated === true
  if (options.cpu === true || backend.cpuScanout === true) {
    return allocate_cpu(backend, fd, mode, dedicated, ops)
  }
  const prime = await allocate_prime(backend, fd, mode, dedicated, ops).catch(the_error)
  if (!(prime instanceof Error) && prime !== null && prime !== undefined) return prime
  if (prime instanceof Error) console.error(`dominux: dmabuf scanout unavailable: ${prime.message}`)
  return allocate_cpu(backend, fd, mode, dedicated, ops)
}

export const release_scanout = async (backend, head, ops = default_scanout_ops) => {
  if (head === null || head === undefined) return null
  const fd = head.cardFd
  const release = ops.release_buffers ?? release_buffers
  const dispose = ops.dispose_scanout_targets ?? default_scanout_ops.dispose_scanout_targets
  if (head.cpuScanout === true && Array.isArray(head.buffers)) {
    await release(fd, head.buffers).catch(the_error)
  } else if (Array.isArray(head.exportImages) && head.exportImages.length > 0) {
    await dispose(fd, head.exportImages, head.exportFbs, backend?.renderer ?? null).catch(the_error)
  }
  if (head.cpuImage !== null && head.cpuImage !== undefined) {
    if (head.cpuImage !== head.scanoutImage || head.ownsScanoutImage === true) {
      backend?.renderer?.free_image?.(head.cpuImage)
    }
    head.cpuImage = null
  }
  if (head.ownsScanoutImage === true && head.scanoutImage !== null && head.scanoutImage !== undefined &&
      head.cpuScanout !== true) {
    backend?.renderer?.free_image?.(head.scanoutImage)
  }
  head.exportImages = null
  head.exportFbs = null
  head.buffers = null
  head.scanoutShadow = null
  head.primeMissed = null
  head.primeSources = null
  head.scanoutImage = null
  head.ownsScanoutImage = false
  head.fbId = 0
  if (head.kms !== null && head.kms !== undefined) head.kms.fbId = 0
  return null
}

export const destroy_head_mode = async (backend, fd, modeId, ops = default_scanout_ops) => {
  if (!(modeId > 0)) return null
  if (typeof ops?.destroy_mode_blob !== 'function') return null
  if (ops.destroy_mode_blob === default_scanout_ops.destroy_mode_blob && backend?.destroyModeBlobs !== true) return null
  await Promise.resolve().then(() => ops.destroy_mode_blob(fd, modeId)).catch(the_error)
  return null
}

export const release_desc = async (backend, fd, desc, ops = default_scanout_ops) => {
  const temp = {
    cardFd: fd,
    cpuScanout: desc.cpuScanout,
    buffers: desc.buffers,
    exportImages: desc.exportImages,
    exportFbs: desc.exportFbs,
    cpuImage: desc.cpuScanout === true ? desc.image ?? null : null,
    scanoutImage: desc.image ?? null,
    ownsScanoutImage: desc.ownsImage === true,
    kms: null,
  }
  await release_scanout(backend, temp, ops)
  return null
}

const initial_flip_state = () => ({
  frontIndex: 0,
  primeFront: 0,
  primeBack: 0,
  primeFlipTo: null,
  primeStaged: null,
  primeAwait: null,
  primeAwaitAt: 0,
  flipPending: false,
  flipIndex: null,
  flipCount: 0,
  flipFallbacks: 0,
  flipIssuedAt: 0,
  nextFrameAt: 0,
  lastFlip: null,
  scanoutFb: 0,
  outputOff: false,
  firstFrame: true,
  pendingFlip: null,
  residualDamage: [],
  frameKey: null,
})

export const assign_scanout = (head, desc) => {
  head.cpuScanout = desc.cpuScanout === true
  head.exportImages = desc.exportImages ?? null
  head.exportFbs = desc.exportFbs ?? null
  head.primeMissed = desc.primeMissed ?? (Array.isArray(desc.exportImages)
    ? desc.exportImages.map(() => [])
    : null)
  head.primeSources = null
  head.buffers = desc.buffers ?? null
  head.scanoutShadow = desc.shadow ?? null
  head.cpuImage = desc.cpuScanout === true ? desc.image ?? null : null
  head.scanoutImage = desc.image ?? null
  head.ownsScanoutImage = desc.ownsImage === true
  head.fbId = desc.fbId ?? 0
  Object.assign(head, initial_flip_state())
  head.scanoutFb = head.fbId
  if (head.kms !== null && head.kms !== undefined) head.kms.fbId = head.fbId
  return head
}

export const make_kms = ({ cardIndex, crtcId, planeId, cursorPlaneId, modeId, connectorId, mode, fbId = 0 }) => ({
  cardIndex,
  crtcId,
  planeId,
  cursorPlaneId,
  modeId,
  connectorId,
  mode,
  width: mode_width(mode),
  height: mode_height(mode),
  fbId,
})

export const create_head = ({
  output, card, mode, crtcId, planeId, cursorPlaneId, modeId, scanout, primary,
}) => {
  const kms = make_kms({
    cardIndex: card.index,
    crtcId,
    planeId,
    cursorPlaneId,
    modeId,
    connectorId: output.connectorId,
    mode,
    fbId: scanout?.fbId ?? 0,
  })
  const head = {
    id: output.id,
    outputId: output.id,
    name: output.name,
    cardIndex: card.index,
    cardPath: card.path,
    cardFd: card.drm.fd,
    connectorId: output.connectorId,
    drmCrtcId: crtcId,
    crtc: namespaced_id(crtcId, card.index),
    planeId,
    cursorPlaneId: cursorPlaneId ?? 0,
    mode,
    modeId,
    x: output.x ?? 0,
    y: output.y ?? 0,
    width: mode_width(mode),
    height: mode_height(mode),
    mmWidth: output.mmWidth ?? 0,
    mmHeight: output.mmHeight ?? 0,
    active: true,
    primary: primary === true,
    kms,
    modeSet: false,
    outputOff: false,
    direct: null,
    cpuImage: null,
    ownsScanoutImage: false,
    ...initial_flip_state(),
  }
  if (scanout !== null && scanout !== undefined) assign_scanout(head, scanout)
  return head
}

export const attach_head = async (state, output, card, mode, crtcId, options = {}) => {
  const ops = options.ops ?? default_scanout_ops
  const backend = state.backend
  const fd = card.drm.fd
  const resources = card.drm.resources
  const plane = await Promise.resolve()
    .then(() => ops.find_primary_plane(fd, resources, crtcId))
    .catch(the_error)
  if (plane === null || plane === undefined || plane instanceof Error) {
    return plane instanceof Error ? plane : new Error(`dominux: CRTC ${crtcId} has no primary plane`)
  }
  const cursorPlane = options.withCursor === true && typeof ops.find_cursor_plane === 'function'
    ? await Promise.resolve().then(() => ops.find_cursor_plane(fd, resources, crtcId)).catch(the_error)
    : null
  const cursorCaps = options.withCursor === true && typeof ops.cursor_max_size === 'function'
    ? await Promise.resolve().then(() => ops.cursor_max_size(fd)).catch(the_error)
    : {}
  const modeId = await Promise.resolve().then(() => ops.create_mode_blob(fd, mode)).catch(the_error)
  if (modeId instanceof Error || modeId === null || modeId === undefined) {
    return modeId instanceof Error ? modeId : new Error('dominux: cannot create the mode blob')
  }
  const desc = await allocate_scanout(backend, fd, mode, {
    cpu: options.cpu === true,
    dedicated: options.dedicated === true,
    ops,
  }).catch(the_error)
  if (desc === null || desc === undefined || desc instanceof Error) {
    await destroy_head_mode(backend, fd, modeId, ops)
    return desc instanceof Error ? desc : new Error('dominux: cannot allocate scanout buffers')
  }
  if (options.commit !== false) {
    const committed = await Promise.resolve()
      .then(() => ops.set_crtc(fd, { crtcId, fbId: desc.fbId, connectors: [output.connectorId], mode }))
      .catch(the_error)
    if (committed instanceof Error) {
      await release_desc(backend, fd, desc, ops)
      await destroy_head_mode(backend, fd, modeId, ops)
      return committed
    }
  }
  const head = create_head({
    output,
    card,
    mode,
    crtcId,
    planeId: plane.id,
    cursorPlaneId: cursorPlane instanceof Error || cursorPlane === null ? 0 : cursorPlane?.id ?? 0,
    modeId,
    scanout: desc,
    primary: options.primary === true,
  })
  head.modeSet = options.commit !== false
  if (head.modeSet) {
    head.kms.fbId = desc.fbId
    head.scanoutFb = desc.fbId
  }
  head.cursorCaps = cursorCaps instanceof Error ? {} : cursorCaps ?? {}
  if (options.cursorCaps !== undefined) head.cursorCaps = options.cursorCaps
  if (plane.properties !== undefined) head.planeProperties = plane.properties
  return head
}

export const head_set_crtc = async (head, fbId, ops = default_scanout_ops) => {
  const result = await Promise.resolve().then(() => ops.set_crtc(head.cardFd, {
    crtcId: head.drmCrtcId,
    fbId,
    connectors: [head.connectorId],
    mode: head.mode,
  })).catch(the_error)
  return result instanceof Error ? result : null
}

export const head_disable_crtc = async (head, ops = default_scanout_ops) => {
  const result = await Promise.resolve().then(() => ops.disable_crtc(head.cardFd, {
    crtcId: head.drmCrtcId,
    connectors: [head.connectorId],
  })).catch(the_error)
  return result instanceof Error ? result : null
}
