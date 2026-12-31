import { mark_damage } from 'rt:x11/server/damage.js'
import { is_core_master, master_pointer_id, masters_of, pointer_of, resolve_master } from 'rt:x11/server/input/masters.js'
import { create_dumb, cursor_ioctl, cursor_ioctl_legacy, DRM_MODE_CURSOR_FLAGS, gem_close } from './drm.js'
import { load_shim } from './shim.js'
import { the_error } from '../async.js'
import { trace } from '../server/trace.js'
import { cursor_plane_size, premultiplied_pixels } from './cursor-pixels.js'
import { cursor_size, cursor_view, read_pixels } from './cursor-software.js'
const CURSOR_MIN = 64
const hardware_state = (state) => {
  const backend = state.backend
  const cursor = backend?.cursorState
  if (backend == null || cursor == null) return null
  if (cursor.failed === true || backend.modeSet !== true) return null
  return cursor
}
const store_pixels = async (shim, dumb, pixels, width, height, bufferSize) => {
  const row = width * 4
  const padded = new Uint8Array(dumb.pitch * bufferSize)
  for (let y = 0; y < height; y++) padded.set(pixels.subarray(y * row, (y + 1) * row), y * dumb.pitch)
  await shim.write_bytes(dumb.mapPtr, padded)
}
const load_image = async (state, cursor, master = null) => {
  const { width, height } = cursor_size(state, master)
  const view = cursor_view(state, master), image = view.imageHandle
  const bufferSize = cursor_plane_size(width, height, cursor.maxWidth, cursor.maxHeight)
  if (bufferSize === 0) {
    const limit = `${cursor.maxWidth}x${cursor.maxHeight}`
    return new Error(`dominux: cursor ${width}x${height} does not fit the ${limit} plane`)
  }
  const masterId = master_pointer_id(state, master)
  const unchanged = cursor.image === image && cursor.masterId === masterId && cursor.width === width &&
    cursor.height === height && cursor.bufferSize === bufferSize && cursor.handle !== 0
  if (unchanged) return null
  const known = view.pixels instanceof Uint8Array && view.pixels.length >= width * height * 4
  const pixels = known ? premultiplied_pixels(view.pixels) : await read_pixels(state, image, width, height)
  if (pixels === null) return new Error('dominux: cursor image has no readable pixels')
  let ink = 0, light = 0
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] === 0) continue
    ink++
    if (pixels[index - 3] > 0x80) light++
  }
  trace('cursor/load', () => ({ width, height, bufferSize, ink, light }))
  const backend = state.backend, shim = await load_shim()
  const dumb = await create_dumb(backend.drmFd, bufferSize, bufferSize, 32)
  if (dumb.pitch !== bufferSize * 4) {
    await gem_close(backend.drmFd, dumb.handle).catch(the_error)
    return new Error(`dominux: cursor pitch ${dumb.pitch} is not ${bufferSize * 4}`)
  }
  await store_pixels(shim, dumb, pixels, width, height, bufferSize)
  const previous = cursor.handle
  Object.assign(cursor, {
    image,
    masterId,
    width,
    height,
    bufferSize,
    handle: dumb.handle,
    reload: true,
    enabled: false,
  })
  if (previous > 0 && previous !== dumb.handle) await gem_close(backend.drmFd, previous).catch(the_error)
  return null
}
const cursor_position = (state, master = null) => {
  const pointer = pointer_of(state, master) ?? state.input?.pointer ?? { x: 0, y: 0 }
  const image = cursor_view(state, master).image ?? {}
  return {
    x: Math.round(pointer.x ?? 0) - (image.hotspotX ?? 0),
    y: Math.round(pointer.y ?? 0) - (image.hotspotY ?? 0),
  }
}
const cursor_failed = (state, error) => {
  const backend = state.backend
  const cursor = backend?.cursorState
  if (cursor != null) {
    cursor.failed = true
    cursor.enabled = false
  }
  if (backend != null) {
    backend.cursorInHardware = false
    backend.cursorAt = null
    const off = {
      flags: DRM_MODE_CURSOR_FLAGS.BO,
      crtcId: backend.kms?.crtcId,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      handle: 0,
      hotX: 0,
      hotY: 0,
    }
    cursor_ioctl(backend.drmFd, off).catch(the_error)
  }
  state.cursorVisible = true
  mark_damage(state, state.screen.root, 0, 0, state.screen.width, state.screen.height)
  console.error(`dominux: hardware cursor disabled: ${error.message}`)
  return null
}
const apply_cursor = async (state, cursor, request) => {
  const fd = state.backend.drmFd
  if (cursor.legacy === true) return cursor_ioctl_legacy(fd, request).catch(the_error)
  const modern = await cursor_ioctl(fd, request).catch(the_error)
  if (!(modern instanceof Error)) return modern
  const legacy = await cursor_ioctl_legacy(fd, request).catch(the_error)
  if (legacy instanceof Error) return modern
  cursor.legacy = true
  if (cursor.legacyLogged !== true) {
    cursor.legacyLogged = true
    console.error(`dominux: CURSOR2 rejected (${modern.message}); falling back to CURSOR`)
  }
  return legacy
}
const send_cursor = async (state, cursor, reload, position, master = null) => {
  const image = cursor_view(state, master).image ?? {}
  const flags = reload ? DRM_MODE_CURSOR_FLAGS.BO | DRM_MODE_CURSOR_FLAGS.MOVE : DRM_MODE_CURSOR_FLAGS.MOVE
  const applied = await apply_cursor(state, cursor, {
    flags,
    crtcId: state.backend.kms.crtcId,
    x: position.x,
    y: position.y,
    width: reload ? cursor.bufferSize : 0,
    height: reload ? cursor.bufferSize : 0,
    handle: reload ? cursor.handle : 0,
    hotX: image.hotspotX ?? 0,
    hotY: image.hotspotY ?? 0,
  })
  if (applied instanceof Error) return applied
  Object.assign(cursor, {
    x: position.x,
    y: position.y,
    enabled: true,
    reload: false,
    masterId: master_pointer_id(state, master),
  })
  // cursorVisible is the core cursor view's visibility, not a software-draw switch:
  // clearing it makes select_hardware_master drop the cursor and freezes the plane.
  if (reload !== true && cursor.moved !== true) cursor.moved = true
  if (cursor.reported !== true) {
    cursor.reported = true
    console.log(
      `dominux: hardware cursor on plane ${cursor.plane.id}${cursor.legacy === true ? ' (legacy CURSOR)' : ''}`,
    )
  }
  return null
}
const cursor_visible_for = (state, master) => {
  if (state.cursorHidden === true) return false
  const view = cursor_view(state, master)
  if (view.visible === false) return false
  if (view.imageHandle == null) return false
  return true
}
const select_hardware_master = (state) => {
  const masters = masters_of(state)
  if (!(masters instanceof Map) || masters.size === 0) return null
  let chosen = null
  for (const pair of masters.values()) {
    if (!cursor_visible_for(state, pair)) continue
    if (chosen === null || (pair.mru ?? 0) > (chosen.mru ?? 0)) chosen = pair
  }
  if (chosen === null) return null
  return chosen
}
export const sync_cursor = async (state, master = null) => {
  const cursor = hardware_state(state)
  const chosen = master == null ? select_hardware_master(state) : resolve_master(state, master)
  if (state.backend?.cursorInHardware === true && chosen !== null && state.backend?.cursorProxied !== true) {
    state.backend.cursorOwner = master_pointer_id(state, chosen)
  }
  if (cursor === null) return
  if (state.cursorHidden === true || chosen === null || !cursor_visible_for(state, chosen)) {
    if (state.cursorHidden === true || chosen !== null) await hide_hardware_cursor(state)
    return
  }
  const cursorId = master_pointer_id(state, chosen), chosenCore = is_core_master(state, chosen)
  const switched = cursor.masterId !== undefined && cursor.masterId !== cursorId
  state.backend.cursorOwner = cursorId
  if (!chosenCore && state.cursorHidden !== true) state.cursorVisible = true
  if (switched) cursor.enabled = false
  const loaded = await load_image(state, cursor, chosen).catch(the_error)
  if (loaded instanceof Error) return cursor_failed(state, loaded)
  const position = cursor_position(state, chosen), reload = cursor.reload === true || cursor.enabled !== true
  if (reload === false && cursor.x === position.x && cursor.y === position.y) return
  trace('cursor/sync', () => ({ reload, enabled: cursor.enabled, x: position.x, y: position.y }))
  const applied = await send_cursor(state, cursor, reload, position, chosen)
  if (applied instanceof Error) cursor_failed(state, applied)
}
const hide_hardware_cursor = async (state) => {
  const cursor = hardware_state(state)
  if (cursor === null || cursor.enabled !== true) return
  const position = cursor_position(state)
  const applied = await apply_cursor(state, cursor, {
    flags: DRM_MODE_CURSOR_FLAGS.BO,
    crtcId: state.backend.kms.crtcId,
    x: position.x,
    y: position.y,
    width: 0,
    height: 0,
    handle: 0,
    hotX: 0,
    hotY: 0,
  })
  if (applied instanceof Error) return cursor_failed(state, applied)
  cursor.enabled = false
  cursor.x = null
  return null
}
export const resync_hardware_cursor = async (state) => {
  const cursor = hardware_state(state)
  if (cursor === null) return false
  // The kernel clears the cursor plane across a VT switch; re-arm it after the CRTC returns.
  cursor.enabled = false
  cursor.x = null
  cursor.y = null
  cursor.reload = true
  await state.backend?.syncCursor?.(state).catch(the_error)
  return true
}
export const drop_hardware_cursor = async (state) => {
  const backend = state.backend
  if (backend == null) return null
  if (backend.cursorInHardware === true) await hide_hardware_cursor(state).catch(the_error)
  Object.assign(backend, {
    cursorPlane: null,
    cursorState: null,
    cursorInHardware: false,
    cursorProxied: false,
    cursorOwner: null,
    cursorBox: null,
    syncCursor: () => null,
  })
  state.cursorVisible = state.cursorHidden !== true
  return null
}
export const wrap_cursor_visibility = (state) => {
  const backend = state.backend
  const hide = backend.hide_cursor, show = backend.show_cursor
  backend.hide_cursor = () => {
    state.cursorVisible = false
    return typeof hide === 'function' ? hide() : null
  }
  backend.show_cursor = () => {
    state.cursorVisible = true
    return typeof show === 'function' ? show() : null
  }
  return null
}
export const install_hardware_cursor = (state, plane, caps = {}) => {
  const backend = state.backend
  if (backend == null) return
  Object.assign(backend, {
    cursorPlane: plane ?? null,
    cursorInHardware: plane != null,
    cursorProxied: false,
    cursorOwner: plane == null ? null : master_pointer_id(state),
    cursorState: plane == null ? null : {
      plane,
      maxWidth: caps.width ?? CURSOR_MIN,
      maxHeight: caps.height ?? CURSOR_MIN,
      handle: 0,
      image: null,
      width: 0,
      height: 0,
      bufferSize: 0,
      x: null,
      y: null,
      reload: false,
      enabled: false,
      failed: false,
      reported: false,
      moved: false,
      legacy: false,
      legacyLogged: false,
    },
    set_cursor: () => null,
    syncCursor: () => sync_cursor(state),
    hide_cursor: () => hide_hardware_cursor(state),
  })
}
