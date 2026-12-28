import { read_struct, write_struct } from './structs_base.js'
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
  nameBytes: 32,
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
export const write_get_plane = (ptr, plane) =>
  write_struct(ptr, GET_PLANE, [
    ['u32', 'planeId', plane.planeId],
    ['u32', 'countFormatTypes', plane.countFormatTypes],
    ['ptr', 'formatTypePtr', plane.formatTypePtr],
  ])
export const read_get_plane = (ptr) =>
  read_struct(ptr, GET_PLANE, [
    ['planeId', 'u32', 'planeId'],
    ['crtcId', 'u32', 'crtcId'],
    ['fbId', 'u32', 'fbId'],
    ['possibleCrtcs', 'u32', 'possibleCrtcs'],
    ['gammaSize', 'u32', 'gammaSize'],
    ['countFormatTypes', 'u32', 'countFormatTypes'],
  ])
export const write_plane_res = (ptr, res) =>
  write_struct(ptr, PLANE_RES, [
    ['u32', 'countPlanes', res.countPlanes],
    ['ptr', 'planeIdPtr', res.planeIdPtr],
  ])
export const read_plane_res = (ptr) => read_struct(ptr, PLANE_RES, [['countPlanes', 'u32', 'countPlanes']])
export const write_get_property = (ptr, prop) =>
  write_struct(ptr, GET_PROPERTY, [
    ['u32', 'propId', prop.propId],
    ['u32', 'countValues', prop.countValues],
    ['u32', 'countEnumBlobs', prop.countEnumBlobs],
    ['ptr', 'valuesPtr', prop.valuesPtr],
    ['ptr', 'enumBlobPtr', prop.enumBlobPtr],
  ])
export const read_get_property = (ptr) =>
  read_struct(ptr, GET_PROPERTY, [
    ['propId', 'u32', 'propId'],
    ['flags', 'u32', 'flags'],
    ['name', 'str', 'name'],
    ['countValues', 'u32', 'countValues'],
    ['countEnumBlobs', 'u32', 'countEnumBlobs'],
  ])
export const write_obj_properties = (ptr, query) =>
  write_struct(ptr, OBJ_GET_PROPERTIES, [
    ['u32', 'countProps', query.countProps],
    ['u32', 'objId', query.objId],
    ['u32', 'objType', query.objType],
    ['ptr', 'propsPtr', query.propsPtr],
    ['ptr', 'propValuesPtr', query.propValuesPtr],
  ])
export const read_obj_properties = (ptr) => read_struct(ptr, OBJ_GET_PROPERTIES, [['countProps', 'u32', 'countProps']])
export const write_atomic = (ptr, atomic) =>
  write_struct(ptr, ATOMIC, [
    ['u32', 'flags', atomic.flags],
    ['u32', 'countObjs', atomic.countObjs],
    ['u64', 'userData', atomic.userData],
    ['ptr', 'objsPtr', atomic.objsPtr],
    ['ptr', 'countPropsPtr', atomic.countPropsPtr],
    ['ptr', 'propsPtr', atomic.propsPtr],
    ['ptr', 'propValuesPtr', atomic.propValuesPtr],
  ])
export const write_prime_handle = (ptr, handle) =>
  write_struct(ptr, PRIME_HANDLE, [
    ['u32', 'handle', handle.handle],
    ['u32', 'flags', handle.flags],
    ['i32', 'fd', handle.fd ?? -1],
  ])
export const read_prime_handle = (ptr) =>
  read_struct(ptr, PRIME_HANDLE, [
    ['handle', 'u32', 'handle'],
    ['flags', 'u32', 'flags'],
    ['fd', 'i32', 'fd'],
  ])
export const write_create_blob = (ptr, blob) =>
  write_struct(ptr, CREATE_BLOB, [
    ['u32', 'length', blob.length],
    ['ptr', 'data', blob.data],
  ])
export const read_create_blob = (ptr) => read_struct(ptr, CREATE_BLOB, [['blobId', 'u32', 'blobId']])
export const write_cursor2 = (ptr, cursor) =>
  write_struct(ptr, CURSOR2, [
    ['u32', 'flags', cursor.flags],
    ['u32', 'crtcId', cursor.crtcId],
    ['i32', 'x', cursor.x],
    ['i32', 'y', cursor.y],
    ['u32', 'width', cursor.width],
    ['u32', 'height', cursor.height],
    ['u32', 'handle', cursor.handle],
    ['i32', 'hotX', cursor.hotX],
    ['i32', 'hotY', cursor.hotY],
  ])
export const write_cursor = (ptr, cursor) =>
  write_struct(ptr, CURSOR, [
    ['u32', 'flags', cursor.flags],
    ['u32', 'crtcId', cursor.crtcId],
    ['i32', 'x', cursor.x],
    ['i32', 'y', cursor.y],
    ['u32', 'width', cursor.width],
    ['u32', 'height', cursor.height],
    ['u32', 'handle', cursor.handle],
  ])
export const write_get_blob = (ptr, blob) =>
  write_struct(ptr, GET_BLOB, [
    ['u32', 'blobId', blob.blobId],
    ['u32', 'length', blob.length],
    ['ptr', 'data', blob.data],
  ])
export const read_get_blob = (ptr) =>
  read_struct(ptr, GET_BLOB, [
    ['blobId', 'u32', 'blobId'],
    ['length', 'u32', 'length'],
  ])
