// structs_atomic — plane/property/atomic/event/blob layouts for KMS.

import { build, emit, poke_fields, text_at, view_of } from './structs_base.js'
import { load_shim } from './shim.js'

export const GET_PLANE = Object.freeze({
  size: 32,
  planeId: 0,
  crtcId: 4,
  fbId: 8,
  possibleCrtcs: 12,
  gammaSize: 16,
  countFormatTypes: 20,
  formatTypePtr: 24,
})
export const PLANE_RES = Object.freeze({ size: 16, planeIdPtr: 0, countPlanes: 8 })
export const GET_PROPERTY = Object.freeze({
  size: 64,
  valuesPtr: 0,
  enumBlobPtr: 8,
  propId: 16,
  flags: 20,
  name: 24,
  countValues: 56,
  countEnumBlobs: 60,
})
export const OBJ_GET_PROPERTIES = Object.freeze({
  size: 32,
  propsPtr: 0,
  propValuesPtr: 8,
  countProps: 16,
  objId: 20,
  objType: 24,
})
export const ATOMIC = Object.freeze({
  size: 56,
  flags: 0,
  countObjs: 4,
  objsPtr: 8,
  countPropsPtr: 16,
  propsPtr: 24,
  propValuesPtr: 32,
  reserved: 40,
  userData: 48,
})
export const DRM_EVENT = Object.freeze({ size: 8, type: 0, length: 4 })
export const PRIME_HANDLE = Object.freeze({ size: 12, handle: 0, flags: 4, fd: 8 })
export const CREATE_BLOB = Object.freeze({ size: 16, data: 0, length: 8, blobId: 12 })
export const CURSOR2 = Object.freeze({
  size: 36,
  flags: 0,
  crtcId: 4,
  x: 8,
  y: 12,
  width: 16,
  height: 20,
  handle: 24,
  hotX: 28,
  hotY: 32,
})
export const CURSOR = Object.freeze({ size: 28, flags: 0, crtcId: 4, x: 8, y: 12, width: 16, height: 20, handle: 24 })
export const GET_BLOB = Object.freeze({ size: 16, blobId: 0, length: 4, data: 8 })

export const write_get_plane = async (ptr, plane) => {
  const shim = await load_shim()
  await emit(ptr, build(GET_PLANE.size, (view) => {
    view.setUint32(GET_PLANE.planeId, plane.planeId ?? 0, true)
    view.setUint32(GET_PLANE.countFormatTypes, plane.countFormatTypes ?? 0, true)
  }))
  await poke_fields(shim, ptr, [[GET_PLANE.formatTypePtr, plane.formatTypePtr]])
  return ptr
}

export const read_get_plane = async (ptr) => {
  const view = await view_of(ptr, GET_PLANE.size)
  return {
    planeId: view.getUint32(GET_PLANE.planeId, true),
    crtcId: view.getUint32(GET_PLANE.crtcId, true),
    fbId: view.getUint32(GET_PLANE.fbId, true),
    possibleCrtcs: view.getUint32(GET_PLANE.possibleCrtcs, true),
    gammaSize: view.getUint32(GET_PLANE.gammaSize, true),
    countFormatTypes: view.getUint32(GET_PLANE.countFormatTypes, true),
  }
}

export const write_plane_res = async (ptr, res) => {
  const shim = await load_shim()
  await emit(ptr, build(PLANE_RES.size, (view) => {
    view.setUint32(PLANE_RES.countPlanes, res.countPlanes ?? 0, true)
  }))
  await poke_fields(shim, ptr, [[PLANE_RES.planeIdPtr, res.planeIdPtr]])
  return ptr
}

export const read_plane_res = async (ptr) => {
  const view = await view_of(ptr, PLANE_RES.size)
  return { countPlanes: view.getUint32(PLANE_RES.countPlanes, true) }
}

export const write_get_property = async (ptr, prop) => {
  const shim = await load_shim()
  await emit(ptr, build(GET_PROPERTY.size, (view) => {
    view.setUint32(GET_PROPERTY.propId, prop.propId ?? 0, true)
    view.setUint32(GET_PROPERTY.countValues, prop.countValues ?? 0, true)
    view.setUint32(GET_PROPERTY.countEnumBlobs, prop.countEnumBlobs ?? 0, true)
  }))
  await poke_fields(shim, ptr, [
    [GET_PROPERTY.valuesPtr, prop.valuesPtr],
    [GET_PROPERTY.enumBlobPtr, prop.enumBlobPtr],
  ])
  return ptr
}

export const read_get_property = async (ptr) => {
  const view = await view_of(ptr, GET_PROPERTY.size)
  return {
    propId: view.getUint32(GET_PROPERTY.propId, true),
    flags: view.getUint32(GET_PROPERTY.flags, true),
    name: text_at(view, GET_PROPERTY.name, 32),
    countValues: view.getUint32(GET_PROPERTY.countValues, true),
    countEnumBlobs: view.getUint32(GET_PROPERTY.countEnumBlobs, true),
  }
}

export const write_obj_properties = async (ptr, query) => {
  const shim = await load_shim()
  await emit(ptr, build(OBJ_GET_PROPERTIES.size, (view) => {
    view.setUint32(OBJ_GET_PROPERTIES.countProps, query.countProps ?? 0, true)
    view.setUint32(OBJ_GET_PROPERTIES.objId, query.objId ?? 0, true)
    view.setUint32(OBJ_GET_PROPERTIES.objType, query.objType ?? 0, true)
  }))
  await poke_fields(shim, ptr, [
    [OBJ_GET_PROPERTIES.propsPtr, query.propsPtr],
    [OBJ_GET_PROPERTIES.propValuesPtr, query.propValuesPtr],
  ])
  return ptr
}

export const read_obj_properties = async (ptr) => {
  const view = await view_of(ptr, OBJ_GET_PROPERTIES.size)
  return { countProps: view.getUint32(OBJ_GET_PROPERTIES.countProps, true) }
}

export const write_atomic = async (ptr, atomic) => {
  const shim = await load_shim()
  await emit(ptr, build(ATOMIC.size, (view) => {
    view.setUint32(ATOMIC.flags, atomic.flags ?? 0, true)
    view.setUint32(ATOMIC.countObjs, atomic.countObjs ?? 0, true)
    view.setBigUint64(ATOMIC.reserved, 0n, true)
    view.setBigUint64(ATOMIC.userData, BigInt(atomic.userData ?? 0), true)
  }))
  await poke_fields(shim, ptr, [
    [ATOMIC.objsPtr, atomic.objsPtr],
    [ATOMIC.countPropsPtr, atomic.countPropsPtr],
    [ATOMIC.propsPtr, atomic.propsPtr],
    [ATOMIC.propValuesPtr, atomic.propValuesPtr],
  ])
  return ptr
}

export const read_drm_event = (view, offset) => ({
  type: view.getUint32(offset + DRM_EVENT.type, true),
  length: view.getUint32(offset + DRM_EVENT.length, true),
})

export const write_prime_handle = (ptr, handle) =>
  emit(ptr, build(PRIME_HANDLE.size, (view) => {
    view.setUint32(PRIME_HANDLE.handle, handle.handle ?? 0, true)
    view.setUint32(PRIME_HANDLE.flags, handle.flags ?? 0, true)
    view.setInt32(PRIME_HANDLE.fd, handle.fd ?? -1, true)
  }))

export const read_prime_handle = async (ptr) => {
  const view = await view_of(ptr, PRIME_HANDLE.size)
  return {
    handle: view.getUint32(PRIME_HANDLE.handle, true),
    flags: view.getUint32(PRIME_HANDLE.flags, true),
    fd: view.getInt32(PRIME_HANDLE.fd, true),
  }
}

export const write_create_blob = async (ptr, blob) => {
  const shim = await load_shim()
  await emit(ptr, build(CREATE_BLOB.size, (view) => {
    view.setUint32(CREATE_BLOB.length, blob.length ?? 0, true)
  }))
  await poke_fields(shim, ptr, [[CREATE_BLOB.data, blob.data]])
  return ptr
}

export const read_create_blob = async (ptr) => {
  const view = await view_of(ptr, CREATE_BLOB.size)
  return { blobId: view.getUint32(CREATE_BLOB.blobId, true) }
}

export const write_cursor2 = (ptr, cursor) =>
  emit(ptr, build(CURSOR2.size, (view) => {
    view.setUint32(CURSOR2.flags, cursor.flags ?? 0, true)
    view.setUint32(CURSOR2.crtcId, cursor.crtcId ?? 0, true)
    view.setInt32(CURSOR2.x, cursor.x ?? 0, true)
    view.setInt32(CURSOR2.y, cursor.y ?? 0, true)
    view.setUint32(CURSOR2.width, cursor.width ?? 0, true)
    view.setUint32(CURSOR2.height, cursor.height ?? 0, true)
    view.setUint32(CURSOR2.handle, cursor.handle ?? 0, true)
    view.setInt32(CURSOR2.hotX, cursor.hotX ?? 0, true)
    view.setInt32(CURSOR2.hotY, cursor.hotY ?? 0, true)
  }))

export const write_cursor = (ptr, cursor) =>
  emit(ptr, build(CURSOR.size, (view) => {
    view.setUint32(CURSOR.flags, cursor.flags ?? 0, true)
    view.setUint32(CURSOR.crtcId, cursor.crtcId ?? 0, true)
    view.setInt32(CURSOR.x, cursor.x ?? 0, true)
    view.setInt32(CURSOR.y, cursor.y ?? 0, true)
    view.setUint32(CURSOR.width, cursor.width ?? 0, true)
    view.setUint32(CURSOR.height, cursor.height ?? 0, true)
    view.setUint32(CURSOR.handle, cursor.handle ?? 0, true)
  }))

export const write_get_blob = async (ptr, blob) => {
  const shim = await load_shim()
  await emit(ptr, build(GET_BLOB.size, (view) => {
    view.setUint32(GET_BLOB.blobId, blob.blobId ?? 0, true)
    view.setUint32(GET_BLOB.length, blob.length ?? 0, true)
  }))
  await poke_fields(shim, ptr, [[GET_BLOB.data, blob.data]])
  return ptr
}

export const read_get_blob = async (ptr) => {
  const view = await view_of(ptr, GET_BLOB.size)
  return { blobId: view.getUint32(GET_BLOB.blobId, true), length: view.getUint32(GET_BLOB.length, true) }
}
