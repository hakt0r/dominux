import { load_shim, NULL, write_bytes } from './shim.js'
import * as S from './structs.js'
import {
  DRM_FORMAT_MOD_LINEAR,
  DRM_FORMAT_XRGB8888,
  error_for,
  IOCTL,
  MAP_SHARED,
  PROT_READ,
  PROT_WRITE,
} from './drm_common.js'
export const drm_io = (nr) => ((0x64 << 8) | nr) >>> 0, DRM_IOCTL_SET_MASTER = drm_io(0x1e)
export const DRM_IOCTL_DROP_MASTER = drm_io(0x1f)
export const create_dumb = async (fd, width, height, bpp = 32) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.CREATE_DUMB.size)
  await S.write_create_dumb(ptr, { width, height, bpp })
  const rc = await shim.ioctl(fd, IOCTL.CREATE_DUMB, ptr)
  if (rc < 0) throw await error_for(shim, `CREATE_DUMB ${width}x${height}`)
  const dumb = await S.read_create_dumb(ptr)
  await S.write_map_dumb(ptr, { handle: dumb.handle })
  const map_rc = await shim.ioctl(fd, IOCTL.MAP_DUMB, ptr)
  if (map_rc < 0) throw await error_for(shim, `MAP_DUMB ${dumb.handle}`)
  const { offset } = await S.read_map_dumb(ptr)
  await shim.free(ptr)
  const mapPtr = await shim.mmap(dumb.size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, offset)
  if (mapPtr === null) throw new Error(`dominux: mmap of dumb buffer ${dumb.handle} failed`)
  return { handle: dumb.handle, pitch: dumb.pitch, size: dumb.size, mapPtr, mapOffset: offset }
}
export const add_fb2 = async (
  fd,
  dumb,
  width,
  height,
  pixelFormat = DRM_FORMAT_XRGB8888,
  modifier = 0n,
  flags = modifier !== 0n ? 2 : 0,
) => {
  const shim = await load_shim(), ptr = await shim.alloc(S.FB_CMD2.size)
  await S.write_fb_cmd2(ptr, {
    width,
    height,
    pixelFormat,
    flags,
    handles: [dumb.handle],
    pitches: [dumb.pitch],
    offsets: [dumb.offset ?? 0],
    modifiers: [modifier],
  })
  const rc = await shim.ioctl(fd, IOCTL.ADDFB2, ptr)
  if (rc < 0) throw await error_for(shim, `ADDFB2 ${width}x${height}`)
  const { fbId } = await S.read_fb_cmd2(ptr)
  await shim.free(ptr)
  return fbId
}
export const rm_fb = async (fd, fbId) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(4), bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, fbId, true)
  await write_bytes(ptr, bytes)
  const rc = await shim.ioctl(fd, IOCTL.RMFB, ptr)
  await shim.free(ptr)
  if (rc < 0) throw await error_for(shim, `RMFB ${fbId}`)
  return null
}
export const gem_close = async (fd, handle) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(8), bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setUint32(0, handle, true)
  await write_bytes(ptr, bytes)
  const rc = await shim.ioctl(fd, IOCTL.GEM_CLOSE, ptr)
  await shim.free(ptr)
  if (rc < 0) throw await error_for(shim, `GEM_CLOSE ${handle}`)
  return null
}
export const prime_handle_to_fd = async (fd, handle) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.PRIME_HANDLE.size)
  await S.write_prime_handle(ptr, { handle, flags: 0 })
  const rc = await shim.ioctl(fd, IOCTL.PRIME_HANDLE_TO_FD, ptr)
  if (rc < 0) return error_for(shim, `PRIME_HANDLE_TO_FD ${handle}`).then(() => -1)
  const { fd: out } = await S.read_prime_handle(ptr)
  await shim.free(ptr)
  return out
}
export const prime_fd_to_handle = async (fd, dmabuf) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.PRIME_HANDLE.size)
  await S.write_prime_handle(ptr, { fd: dmabuf, flags: 0 })
  const rc = await shim.ioctl(fd, IOCTL.PRIME_FD_TO_HANDLE, ptr)
  if (rc < 0) throw await error_for(shim, `PRIME_FD_TO_HANDLE ${dmabuf}`)
  const { handle } = await S.read_prime_handle(ptr)
  await shim.free(ptr)
  return handle
}
const master_ioctl = async (fd, request, name) => {
  const shim = await load_shim()
  const rc = await shim.ioctl(fd, request, NULL)
  if (rc < 0) throw await error_for(shim, name)
  return null
}
export const set_master = (fd) => master_ioctl(fd, DRM_IOCTL_SET_MASTER, 'SET_MASTER')
export const drop_master = (fd) => master_ioctl(fd, DRM_IOCTL_DROP_MASTER, 'DROP_MASTER')
const apply_crtc = async (fd, { crtcId, fbId = 0, connectors = [], mode = null }) => {
  const shim = await load_shim()
  const list = await shim.alloc(Math.max(1, connectors.length) * 4), bytes = new Uint8Array(connectors.length * 4)
  const view = new DataView(bytes.buffer)
  connectors.forEach((id, index) => view.setUint32(index * 4, id, true))
  await write_bytes(list, bytes)
  const ptr = await shim.alloc(S.CRTC.size)
  await S.write_crtc(ptr, {
    countConnectors: connectors.length,
    crtcId,
    fbId,
    x: 0,
    y: 0,
    gammaSize: 0,
    modeValid: mode === null ? 0 : 1,
    mode: mode ?? {},
    setConnectorsPtr: list,
  })
  const rc = await shim.ioctl(fd, IOCTL.SETCRTC, ptr)
  await shim.free(ptr)
  await shim.free(list)
  if (rc < 0) throw await error_for(shim, `SETCRTC ${crtcId}`)
  return null
}
export const set_crtc = (fd, spec) => apply_crtc(fd, spec)
export const disable_crtc = (fd, spec) => apply_crtc(fd, { ...spec, fbId: 0, mode: null })
export const create_mode_blob = async (fd, mode) => {
  const shim = await load_shim()
  const data = await shim.alloc(S.MODEINFO.size)
  await write_bytes(data, S.modeinfo_bytes(mode))
  const ptr = await shim.alloc(S.CREATE_BLOB.size)
  await S.write_create_blob(ptr, { data, length: S.MODEINFO.size })
  const rc = await shim.ioctl(fd, IOCTL.CREATE_PROPBLOB, ptr)
  if (rc < 0) throw await error_for(shim, 'CREATE_PROPBLOB mode')
  const { blobId } = await S.read_create_blob(ptr)
  await shim.free(ptr)
  await shim.free(data)
  return blobId
}
export const destroy_mode_blob = async (fd, blobId) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(4), bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, blobId, true)
  await write_bytes(ptr, bytes)
  const rc = await shim.ioctl(fd, IOCTL.DESTROY_PROPBLOB, ptr)
  await shim.free(ptr)
  if (rc < 0) throw await error_for(shim, `DESTROYPROPBLOB ${blobId}`)
  return null
}
export const create_scanout_buffers = async (fd, width, height, bpp = 32) => {
  const buffers = []
  for (let index = 0; index < 2; index++) {
    const dumb = await create_dumb(fd, width, height, bpp)
    const fbId = await add_fb2(fd, dumb, width, height, DRM_FORMAT_XRGB8888, DRM_FORMAT_MOD_LINEAR)
    buffers.push({ dumb, fbId })
  }
  return buffers
}
export const write_dumb_full = async (dumb, bytes) => {
  const shim = await load_shim()
  await shim.write_bytes(dumb.mapPtr, bytes)
  return null
}
