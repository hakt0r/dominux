// drm_atomic — property lookup by name and the atomic commit / page-flip paths.
// No numeric DRM property ids are assumed.

import { load_shim, read_bytes, write_bytes } from './shim.js'
import * as S from './structs.js'
import {
  IOCTL,
  DRM_MODE_OBJECT_CRTC,
  DRM_MODE_OBJECT_CONNECTOR,
  DRM_MODE_OBJECT_PLANE,
  DRM_PLANE_TYPE_PRIMARY,
  DRM_MODE_ATOMIC_FLAGS,
  DRM_EVENT_FLIP_COMPLETE,
  error_for,
  u32_array,
  u64_array,
} from './drm_common.js'

const property_name = async (fd, propId, shim) => {
  const ptr = await shim.alloc(S.GET_PROPERTY.size)
  await S.write_get_property(ptr, { propId })
  const rc = await shim.ioctl(fd, IOCTL.GETPROPERTY, ptr)
  if (rc < 0) throw await error_for(shim, `GETPROPERTY ${propId}`)
  const { name } = await S.read_get_property(ptr)
  await shim.free(ptr)
  return name
}

export const object_properties = async (fd, objId, objType) => {
  const shim = await load_shim()
  const query = await shim.alloc(S.OBJ_GET_PROPERTIES.size)
  await S.write_obj_properties(query, { objId, objType })
  const first_rc = await shim.ioctl(fd, IOCTL.OBJ_GET_PROPERTIES, query)
  if (first_rc < 0) throw await error_for(shim, `OBJ_GET_PROPERTIES ${objId}`)
  const { countProps } = await S.read_obj_properties(query)
  if (countProps === 0) {
    await shim.free(query)
    return new Map()
  }
  const propsPtr = await shim.alloc(countProps * 4)
  const valuesPtr = await shim.alloc(countProps * 8)
  await S.write_obj_properties(query, { objId, objType, propsPtr, propValuesPtr: valuesPtr, countProps })
  const rc = await shim.ioctl(fd, IOCTL.OBJ_GET_PROPERTIES, query)
  if (rc < 0) throw await error_for(shim, `OBJ_GET_PROPERTIES ${objId} arrays`)
  const ids = await u32_array(propsPtr, countProps)
  const values = await u64_array(valuesPtr, countProps)
  const properties = new Map()
  for (let i = 0; i < ids.length; i++) {
    properties.set(await property_name(fd, ids[i], shim), { id: ids[i], value: values[i] })
  }
  await shim.free(propsPtr)
  await shim.free(valuesPtr)
  await shim.free(query)
  return properties
}

export const find_primary_plane = async (fd, resources, crtcId) => {
  const shim = await load_shim()
  const crtcIndex = resources.crtcs.indexOf(crtcId)
  if (crtcIndex < 0) return null
  const res = await shim.alloc(S.PLANE_RES.size)
  await S.write_plane_res(res, {})
  const first_rc = await shim.ioctl(fd, IOCTL.GET_PLANE_RESOURCES, res)
  if (first_rc < 0) throw await error_for(shim, 'GET_PLANE_RESOURCES')
  const { countPlanes } = await S.read_plane_res(res)
  const idsBuf = await shim.alloc(Math.max(1, countPlanes) * 4)
  await S.write_plane_res(res, { planeIdPtr: idsBuf, countPlanes })
  const rc = await shim.ioctl(fd, IOCTL.GET_PLANE_RESOURCES, res)
  if (rc < 0) throw await error_for(shim, 'GET_PLANE_RESOURCES arrays')
  const ids = countPlanes === 0 ? [] : await u32_array(idsBuf, countPlanes)
  await shim.free(idsBuf)
  await shim.free(res)
  for (const id of ids) {
    const plane = await shim.alloc(S.GET_PLANE.size)
    await S.write_get_plane(plane, { planeId: id })
    const plane_rc = await shim.ioctl(fd, IOCTL.GET_PLANE, plane)
    if (plane_rc < 0) continue
    const info = await S.read_get_plane(plane)
    await shim.free(plane)
    if ((info.possibleCrtcs & (1 << crtcIndex)) === 0) continue
    const properties = await object_properties(fd, id, DRM_MODE_OBJECT_PLANE)
    if (Number(properties.get('type')?.value ?? 0n) === DRM_PLANE_TYPE_PRIMARY) return { id, properties }
  }
  return null
}

const property_entry = (properties, name, value) => {
  const property = properties.get(name)
  return property === undefined ? null : { id: property.id, value, name }
}

const pack_atomic = (entries) => {
  const total = entries.reduce((sum, entry) => sum + entry.props.length, 0)
  const objs = new Uint8Array(entries.length * 4)
  const counts = new Uint8Array(entries.length * 4)
  const props = new Uint8Array(total * 4)
  const values = new Uint8Array(total * 8)
  const objView = new DataView(objs.buffer)
  const countView = new DataView(counts.buffer)
  const propView = new DataView(props.buffer)
  const valueView = new DataView(values.buffer)
  let offset = 0
  entries.forEach((entry, index) => {
    objView.setUint32(index * 4, entry.objId, true)
    countView.setUint32(index * 4, entry.props.length, true)
    for (const prop of entry.props) {
      propView.setUint32(offset * 4, prop.id, true)
      valueView.setBigUint64(offset * 8, BigInt(prop.value), true)
      offset += 1
    }
  })
  return { objs, counts, props, values }
}

export const atomic_commit = async (fd, options) => {
  const { crtcId, planeId = null, fbId = 0, x = 0, y = 0, modeId = 0, connectors = [], width = 0, height = 0 } = options
  const shim = await load_shim()
  const crtc = await object_properties(fd, crtcId, DRM_MODE_OBJECT_CRTC)
  const crtcProps = [property_entry(crtc, 'ACTIVE', 1), property_entry(crtc, 'MODE_ID', modeId)]
  const entries = [{ objId: crtcId, props: crtcProps.filter((prop) => prop !== null) }]
  for (const connectorId of connectors) {
    const connector = await object_properties(fd, connectorId, DRM_MODE_OBJECT_CONNECTOR)
    const props = [property_entry(connector, 'CRTC_ID', crtcId)].filter((prop) => prop !== null)
    entries.push({ objId: connectorId, props })
  }
  if (planeId !== null && width > 0 && height > 0) {
    const plane = await object_properties(fd, planeId, DRM_MODE_OBJECT_PLANE)
    const planeProps = [
      property_entry(plane, 'FB_ID', fbId),
      property_entry(plane, 'CRTC_ID', crtcId),
      property_entry(plane, 'SRC_X', 0),
      property_entry(plane, 'SRC_Y', 0),
      property_entry(plane, 'SRC_W', width << 16),
      property_entry(plane, 'SRC_H', height << 16),
      property_entry(plane, 'CRTC_X', x),
      property_entry(plane, 'CRTC_Y', y),
      property_entry(plane, 'CRTC_W', width),
      property_entry(plane, 'CRTC_H', height),
    ].filter((prop) => prop !== null)
    entries.push({ objId: planeId, props: planeProps })
  }
  const packed = pack_atomic(entries)
  const arrays = [packed.objs, packed.counts, packed.props, packed.values]
  const run = async (flags) => {
    const buffers = await Promise.all(arrays.map((bytes) => shim.alloc(bytes.length)))
    await Promise.all(buffers.map((buffer, index) => write_bytes(buffer, arrays[index])))
    const atomic = await shim.alloc(S.ATOMIC.size)
    await S.write_atomic(atomic, {
      flags,
      countObjs: entries.length,
      objsPtr: buffers[0],
      countPropsPtr: buffers[1],
      propsPtr: buffers[2],
      propValuesPtr: buffers[3],
    })
    const rc = await shim.ioctl(fd, IOCTL.ATOMIC, atomic)
    for (const buffer of [...buffers, atomic]) await shim.free(buffer)
    return rc
  }
  const F = DRM_MODE_ATOMIC_FLAGS
  const candidates = [F.PAGE_FLIP_EVENT | F.NONBLOCK | F.ALLOW_MODESET, F.ALLOW_MODESET, F.PAGE_FLIP_EVENT | F.NONBLOCK, 0]
  let rc = -1
  for (const flags of candidates) {
    rc = await run(flags)
    if (rc >= 0) {
      if (flags !== candidates[0]) console.error(`dominux: atomic accepted flags=${flags}`)
      return null
    }
  }
  console.error(`dominux: atomic failed crtc=${crtcId} plane=${planeId} fb=${fbId} mode=${modeId}`, JSON.stringify(entries))
  throw await error_for(shim, 'ATOMIC')
}

export const wait_page_flip = async (fd) => {
  const shim = await load_shim()
  const buffer = await shim.alloc(256)
  const got = await shim.read(fd, buffer, 256)
  if (got <= 0) {
    await shim.free(buffer)
    return null
  }
  const bytes = await read_bytes(buffer, got)
  await shim.free(buffer)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 0
  while (offset + S.DRM_EVENT.size <= bytes.length) {
    const event = S.read_drm_event(view, offset)
    if (event.length < S.DRM_EVENT.size || offset + event.length > bytes.length) break
    if (event.type === DRM_EVENT_FLIP_COMPLETE && event.length >= 32) {
      return {
        type: event.type,
        frame: view.getUint32(offset + 24, true),
        tvSec: view.getUint32(offset + 16, true),
        tvUsec: view.getUint32(offset + 20, true),
      }
    }
    offset += event.length
  }
  return null
}
