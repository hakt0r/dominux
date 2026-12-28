import { read, ST, write_layout } from './vkbase.js'
import { read_at, read_struct, text_at } from './structs_base.js'
export * from './vkcmds.js'
export const APP_INFO = Object.freeze({
  size: 48,
  sType: 0,
  pNext: 8,
  appName: 16,
  appVersion: 24,
  engineName: 32,
  engineVersion: 40,
  apiVersion: 44,
})
export const INSTANCE_CREATE = Object.freeze({
  size: 64,
  sType: 0,
  pNext: 8,
  flags: 16,
  appInfo: 24,
  layerCount: 32,
  layerNames: 40,
  extCount: 48,
  extNames: 56,
})
export const PROPERTIES = Object.freeze({
  size: 824,
  nameBytes: 256,
  apiVersion: 0,
  driverVersion: 4,
  vendorID: 8,
  deviceID: 12,
  deviceType: 16,
  deviceName: 20,
  uuid: 276,
  limits: 296,
})
export const DEVICE_QUEUE_CREATE = Object.freeze({
  size: 40,
  sType: 0,
  pNext: 8,
  flags: 16,
  family: 20,
  count: 24,
  priorities: 32,
})
export const DEVICE_CREATE = Object.freeze({
  size: 72,
  sType: 0,
  pNext: 8,
  flags: 16,
  queueCount: 20,
  queueInfos: 24,
  layerCount: 32,
  layerNames: 40,
  extCount: 48,
  extNames: 56,
  features: 64,
})
export const IMAGE_CREATE = Object.freeze({
  size: 88,
  sType: 0,
  pNext: 8,
  flags: 16,
  imageType: 20,
  format: 24,
  extent: 28,
  mipLevels: 40,
  arrayLayers: 44,
  samples: 48,
  tiling: 52,
  usage: 56,
  sharingMode: 60,
  familyCount: 64,
  families: 72,
  initialLayout: 80,
})
export const MEMORY_REQUIREMENTS = Object.freeze({ size: 24, bytes: 0, alignment: 8, bits: 16 })
export const MEMORY_ALLOCATE = Object.freeze({ size: 32, sType: 0, pNext: 8, bytes: 16, typeIndex: 24 })
export const EXTERNAL_MEMORY_IMAGE_CREATE = Object.freeze({ size: 24, sType: 0, pNext: 8, handleTypes: 16 })
export const IMPORT_MEMORY_FD = Object.freeze({ size: 24, sType: 0, pNext: 8, handleType: 16, fd: 20 })
export const MEMORY_FD_PROPERTIES = Object.freeze({ size: 24, sType: 0, pNext: 8, bits: 16 })
export const MEMORY_GET_FD = Object.freeze({ size: 32, sType: 0, pNext: 8, memory: 16, handleType: 24 })
export const EXPORT_MEMORY_ALLOCATE = Object.freeze({ size: 24, sType: 0, pNext: 8, handleTypes: 16 })
export const MEMORY_PROPERTIES = Object.freeze({ size: 520, typeCount: 0, types: 4, heapCount: 260, heaps: 264 })
export const DRM_MODIFIER_EXPLICIT = Object.freeze({
  size: 40,
  sType: 0,
  pNext: 8,
  modifier: 16,
  planeCount: 24,
  layouts: 32,
})
export const DRM_MODIFIER_LIST = Object.freeze({ size: 32, sType: 0, pNext: 8, count: 16, modifiers: 24 })
const S_TYPE_DRM_MODIFIER_LIST = 1000158003
export const SUBRESOURCE_LAYOUT = Object.freeze({
  size: 40,
  offset: 0,
  bytes: 8,
  rowPitch: 16,
  arrayPitch: 24,
  depthPitch: 32,
})
export const EXTENSION_PROPERTIES = Object.freeze({ size: 260, nameBytes: 256, name: 0, specVersion: 256 })
export const QUEUE_FAMILY = Object.freeze({ size: 24, flags: 0, count: 4, timestampValid: 8, granularity: 12 })
export const write_application_info = (ptr, info) =>
  write_layout(ptr, APP_INFO, [
    ['u32', 'sType', ST.applicationInfo],
    ['ptr', 'pNext', null],
    ['ptr', 'appName', info.appName],
    ['u32', 'appVersion', info.appVersion],
    ['ptr', 'engineName', info.engineName],
    ['u32', 'engineVersion', info.engineVersion],
    ['u32', 'apiVersion', info.apiVersion],
  ])
export const write_instance_create = (ptr, info) =>
  write_layout(ptr, INSTANCE_CREATE, [
    ['u32', 'sType', ST.instanceCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['ptr', 'appInfo', info.appInfo],
    ['u32', 'layerCount', info.layerCount ?? 0],
    ['ptr', 'layerNames', info.layerNames],
    ['u32', 'extCount', info.extCount ?? 0],
    ['ptr', 'extNames', info.extNames],
  ])
export const write_device_queue_create = (ptr, info) =>
  write_layout(ptr, DEVICE_QUEUE_CREATE, [
    ['u32', 'sType', ST.deviceQueueCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u32', 'family', info.family],
    ['u32', 'count', info.count ?? 1],
    ['ptr', 'priorities', info.priorities],
  ])
export const write_device_create = (ptr, info) =>
  write_layout(ptr, DEVICE_CREATE, [
    ['u32', 'sType', ST.deviceCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u32', 'queueCount', info.queueCount],
    ['ptr', 'queueInfos', info.queueInfos],
    ['u32', 'layerCount', 0],
    ['ptr', 'layerNames', null],
    ['u32', 'extCount', info.extCount ?? 0],
    ['ptr', 'extNames', info.extNames],
    ['ptr', 'features', info.features],
  ])
export const write_image_create = (ptr, info) =>
  write_layout(ptr, IMAGE_CREATE, [
    ['u32', 'sType', ST.imageCreate],
    ['ptr', 'pNext', info.pNext],
    ['u32', 'flags', info.flags ?? 0],
    ['u32', 'imageType', info.imageType ?? 1],
    ['u32', 'format', info.format],
    ['u32', 'extent', info.width],
    ['u32', IMAGE_CREATE.extent + 4, info.height],
    ['u32', IMAGE_CREATE.extent + 8, 1],
    ['u32', 'mipLevels', 1],
    ['u32', 'arrayLayers', 1],
    ['u32', 'samples', 1],
    ['u32', 'tiling', info.tiling ?? 0],
    ['u32', 'usage', info.usage],
    ['u32', 'sharingMode', 0],
    ['u32', 'familyCount', 0],
    ['ptr', 'families', null],
    ['u32', 'initialLayout', info.initialLayout ?? 0],
  ])
export const write_memory_allocate = (ptr, info) =>
  write_layout(ptr, MEMORY_ALLOCATE, [
    ['u32', 'sType', ST.memoryAllocate],
    ['ptr', 'pNext', info.pNext],
    ['u64', 'bytes', info.bytes],
    ['u32', 'typeIndex', info.typeIndex],
  ])
export const write_external_memory_image_create = (ptr, info) =>
  write_layout(ptr, EXTERNAL_MEMORY_IMAGE_CREATE, [
    ['u32', 'sType', ST.externalMemoryImageCreate],
    ['ptr', 'pNext', info.pNext],
    ['u32', 'handleTypes', info.handleTypes],
  ])
export const write_import_memory_fd = (ptr, info) =>
  write_layout(ptr, IMPORT_MEMORY_FD, [
    ['u32', 'sType', ST.importMemoryFd],
    ['ptr', 'pNext', null],
    ['u32', 'handleType', info.handleType],
    ['i32', 'fd', info.fd],
  ])
export const write_memory_fd_properties = (ptr) =>
  write_layout(ptr, MEMORY_FD_PROPERTIES, [
    ['u32', 'sType', ST.memoryFdProperties],
    ['ptr', 'pNext', null],
    ['u32', 'bits', 0],
  ])
export const write_memory_get_fd = (ptr, info) =>
  write_layout(ptr, MEMORY_GET_FD, [
    ['u32', 'sType', ST.memoryGetFd],
    ['ptr', 'pNext', null],
    ['u64', 'memory', info.memory],
    ['u32', 'handleType', info.handleType],
  ])
export const write_export_memory_allocate = (ptr, handleTypes) =>
  write_layout(ptr, EXPORT_MEMORY_ALLOCATE, [
    ['u32', 'sType', ST.exportMemoryAllocate],
    ['ptr', 'pNext', null],
    ['u32', 'handleTypes', handleTypes],
  ])
export const write_drm_modifier_explicit = (ptr, info) =>
  write_layout(ptr, DRM_MODIFIER_EXPLICIT, [
    ['u32', 'sType', ST.drmModifierExplicit],
    ['ptr', 'pNext', null],
    ['u64', 'modifier', info.modifier],
    ['u32', 'planeCount', info.planeCount ?? 1],
    ['ptr', 'layouts', info.layouts],
  ])
export const write_drm_modifier_list = (ptr, info) =>
  write_layout(ptr, DRM_MODIFIER_LIST, [
    ['u32', 'sType', S_TYPE_DRM_MODIFIER_LIST],
    ['ptr', 'pNext', null],
    ['u32', 'count', info.count ?? 1],
    ['ptr', 'modifiers', info.modifiers],
  ])
export const write_subresource_layout = (ptr, layout) =>
  write_layout(ptr, SUBRESOURCE_LAYOUT, [
    ['u64', 'offset', layout.offset],
    ['u64', 'bytes', layout.bytes],
    ['u64', 'rowPitch', layout.rowPitch],
    ['u64', 'arrayPitch', layout.arrayPitch],
    ['u64', 'depthPitch', layout.depthPitch],
  ])
export const read_properties = (ptr) =>
  read_struct(ptr, PROPERTIES, [
    ['apiVersion', 'u32', 'apiVersion'],
    ['driverVersion', 'u32', 'driverVersion'],
    ['vendorID', 'u32', 'vendorID'],
    ['deviceID', 'u32', 'deviceID'],
    ['deviceType', 'u32', 'deviceType'],
    ['deviceName', 'str', 'deviceName'],
  ])
export const read_memory_requirements = async (ptr) => {
  const view = await read(ptr, MEMORY_REQUIREMENTS.size)
  return read_at(view, MEMORY_REQUIREMENTS, 0, [
    ['bytes', 'u64', 'bytes'],
    ['alignment', 'u64', 'alignment'],
    ['bits', 'u32', 'bits'],
  ])
}
export const read_memory_fd_properties = async (ptr) =>
  read_at(await read(ptr, MEMORY_FD_PROPERTIES.size), MEMORY_FD_PROPERTIES, 0, [['bits', 'u32', 'bits']]).bits
export const read_memory_properties = async (ptr) => {
  const view = await read(ptr, MEMORY_PROPERTIES.size)
  const typeCount = view.getUint32(MEMORY_PROPERTIES.typeCount, true)
  const heapCount = view.getUint32(MEMORY_PROPERTIES.heapCount, true)
  const types = Array.from({ length: typeCount }, (_, i) => {
    const base = MEMORY_PROPERTIES.types + i * 8
    return { flags: view.getUint32(base, true), heapIndex: view.getUint32(base + 4, true) }
  })
  const heaps = Array.from({ length: heapCount }, (_, i) => {
    const base = MEMORY_PROPERTIES.heaps + i * 16
    return { size: view.getBigUint64(base, true), flags: view.getUint32(base + 8, true) }
  })
  return { types, heaps }
}
export const read_subresource_layout = (ptr) =>
  read_struct(ptr, SUBRESOURCE_LAYOUT, [
    ['offset', 'u64', 'offset'],
    ['bytes', 'u64', 'bytes'],
    ['rowPitch', 'u64', 'rowPitch'],
  ])
export const read_queue_family_at = (view, base) =>
  read_at(view, QUEUE_FAMILY, base, [
    ['flags', 'u32', 'flags'],
    ['count', 'u32', 'count'],
  ])
export const read_extension_at = (view, base) => ({
  name: text_at(view, base + EXTENSION_PROPERTIES.name, 256),
  specVersion: view.getUint32(base + EXTENSION_PROPERTIES.specVersion, true),
})
