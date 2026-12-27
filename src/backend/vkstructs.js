// vkstructs — Vulkan create/allocate struct layouts. Sizes and offsets were
// checked against <vulkan/vulkan_core.h> with a C fixture; command structs live
// in vkcmds.js and are re-exported here.

import { read, text_at, write } from './vkbase.js'
import { ST } from './vkbase.js'

export * from './vkcmds.js'

export const APP_INFO = Object.freeze({ size: 48, sType: 0, pNext: 8, appName: 16, appVersion: 24, engineName: 32, engineVersion: 40, apiVersion: 44 })
export const INSTANCE_CREATE = Object.freeze({
  size: 64, sType: 0, pNext: 8, flags: 16, appInfo: 24, layerCount: 32, layerNames: 40, extCount: 48, extNames: 56,
})
export const PROPERTIES = Object.freeze({
  size: 824, apiVersion: 0, driverVersion: 4, vendorID: 8, deviceID: 12, deviceType: 16, deviceName: 20, uuid: 276, limits: 296,
})
export const DEVICE_QUEUE_CREATE = Object.freeze({
  size: 40, sType: 0, pNext: 8, flags: 16, family: 20, count: 24, priorities: 32,
})
export const DEVICE_CREATE = Object.freeze({
  size: 72, sType: 0, pNext: 8, flags: 16, queueCount: 20, queueInfos: 24,
  layerCount: 32, layerNames: 40, extCount: 48, extNames: 56, features: 64,
})
export const IMAGE_CREATE = Object.freeze({
  size: 88, sType: 0, pNext: 8, flags: 16, imageType: 20, format: 24, extent: 28,
  mipLevels: 40, arrayLayers: 44, samples: 48, tiling: 52, usage: 56, sharingMode: 60,
  familyCount: 64, families: 72, initialLayout: 80,
})
export const MEMORY_REQUIREMENTS = Object.freeze({ size: 24, bytes: 0, alignment: 8, bits: 16 })
export const MEMORY_ALLOCATE = Object.freeze({ size: 32, sType: 0, pNext: 8, bytes: 16, typeIndex: 24 })
export const EXTERNAL_MEMORY_IMAGE_CREATE = Object.freeze({ size: 24, sType: 0, pNext: 8, handleTypes: 16 })
export const IMPORT_MEMORY_FD = Object.freeze({ size: 24, sType: 0, pNext: 8, handleType: 16, fd: 20 })
export const MEMORY_FD_PROPERTIES = Object.freeze({ size: 24, sType: 0, pNext: 8, bits: 16 })
export const MEMORY_GET_FD = Object.freeze({ size: 32, sType: 0, pNext: 8, memory: 16, handleType: 24 })
export const EXPORT_MEMORY_ALLOCATE = Object.freeze({ size: 24, sType: 0, pNext: 8, handleTypes: 16 })
export const MEMORY_PROPERTIES = Object.freeze({ size: 520, typeCount: 0, types: 4, heapCount: 260, heaps: 264 })
export const DRM_MODIFIER_EXPLICIT = Object.freeze({ size: 40, sType: 0, pNext: 8, modifier: 16, planeCount: 24, layouts: 32 })
export const DRM_MODIFIER_LIST = Object.freeze({ size: 32, sType: 0, pNext: 8, count: 16, modifiers: 24 })
const S_TYPE_DRM_MODIFIER_LIST = 1000158003
export const SUBRESOURCE_LAYOUT = Object.freeze({ size: 40, offset: 0, bytes: 8, rowPitch: 16, arrayPitch: 24, depthPitch: 32 })
export const EXTENSION_PROPERTIES = Object.freeze({ size: 260, name: 0, specVersion: 256 })
export const QUEUE_FAMILY = Object.freeze({ size: 24, flags: 0, count: 4, timestampValid: 8, granularity: 12 })

export const write_application_info = (ptr, info) =>
  write(ptr, APP_INFO.size, [
    ['u32', APP_INFO.sType, ST.applicationInfo],
    ['ptr', APP_INFO.pNext, null],
    ['ptr', APP_INFO.appName, info.appName],
    ['u32', APP_INFO.appVersion, info.appVersion],
    ['ptr', APP_INFO.engineName, info.engineName],
    ['u32', APP_INFO.engineVersion, info.engineVersion],
    ['u32', APP_INFO.apiVersion, info.apiVersion],
  ])

export const write_instance_create = (ptr, info) =>
  write(ptr, INSTANCE_CREATE.size, [
    ['u32', INSTANCE_CREATE.sType, ST.instanceCreate],
    ['ptr', INSTANCE_CREATE.pNext, null],
    ['u32', INSTANCE_CREATE.flags, 0],
    ['ptr', INSTANCE_CREATE.appInfo, info.appInfo],
    ['u32', INSTANCE_CREATE.layerCount, info.layerCount ?? 0],
    ['ptr', INSTANCE_CREATE.layerNames, info.layerNames],
    ['u32', INSTANCE_CREATE.extCount, info.extCount ?? 0],
    ['ptr', INSTANCE_CREATE.extNames, info.extNames],
  ])

export const write_device_queue_create = (ptr, info) =>
  write(ptr, DEVICE_QUEUE_CREATE.size, [
    ['u32', DEVICE_QUEUE_CREATE.sType, ST.deviceQueueCreate],
    ['ptr', DEVICE_QUEUE_CREATE.pNext, null],
    ['u32', DEVICE_QUEUE_CREATE.flags, 0],
    ['u32', DEVICE_QUEUE_CREATE.family, info.family],
    ['u32', DEVICE_QUEUE_CREATE.count, info.count ?? 1],
    ['ptr', DEVICE_QUEUE_CREATE.priorities, info.priorities],
  ])

export const write_device_create = (ptr, info) =>
  write(ptr, DEVICE_CREATE.size, [
    ['u32', DEVICE_CREATE.sType, ST.deviceCreate],
    ['ptr', DEVICE_CREATE.pNext, null],
    ['u32', DEVICE_CREATE.flags, 0],
    ['u32', DEVICE_CREATE.queueCount, info.queueCount],
    ['ptr', DEVICE_CREATE.queueInfos, info.queueInfos],
    ['u32', DEVICE_CREATE.layerCount, 0],
    ['ptr', DEVICE_CREATE.layerNames, null],
    ['u32', DEVICE_CREATE.extCount, info.extCount ?? 0],
    ['ptr', DEVICE_CREATE.extNames, info.extNames],
    ['ptr', DEVICE_CREATE.features, info.features],
  ])

export const write_image_create = (ptr, info) =>
  write(ptr, IMAGE_CREATE.size, [
    ['u32', IMAGE_CREATE.sType, ST.imageCreate],
    ['ptr', IMAGE_CREATE.pNext, info.pNext],
    ['u32', IMAGE_CREATE.flags, info.flags ?? 0],
    ['u32', IMAGE_CREATE.imageType, info.imageType ?? 1],
    ['u32', IMAGE_CREATE.format, info.format],
    ['u32', IMAGE_CREATE.extent, info.width],
    ['u32', IMAGE_CREATE.extent + 4, info.height],
    ['u32', IMAGE_CREATE.extent + 8, 1],
    ['u32', IMAGE_CREATE.mipLevels, 1],
    ['u32', IMAGE_CREATE.arrayLayers, 1],
    ['u32', IMAGE_CREATE.samples, 1],
    ['u32', IMAGE_CREATE.tiling, info.tiling ?? 0],
    ['u32', IMAGE_CREATE.usage, info.usage],
    ['u32', IMAGE_CREATE.sharingMode, 0],
    ['u32', IMAGE_CREATE.familyCount, 0],
    ['ptr', IMAGE_CREATE.families, null],
    ['u32', IMAGE_CREATE.initialLayout, info.initialLayout ?? 0],
  ])

export const write_memory_allocate = (ptr, info) =>
  write(ptr, MEMORY_ALLOCATE.size, [
    ['u32', MEMORY_ALLOCATE.sType, ST.memoryAllocate],
    ['ptr', MEMORY_ALLOCATE.pNext, info.pNext],
    ['u64', MEMORY_ALLOCATE.bytes, info.bytes],
    ['u32', MEMORY_ALLOCATE.typeIndex, info.typeIndex],
  ])

export const write_external_memory_image_create = (ptr, info) =>
  write(ptr, EXTERNAL_MEMORY_IMAGE_CREATE.size, [
    ['u32', EXTERNAL_MEMORY_IMAGE_CREATE.sType, ST.externalMemoryImageCreate],
    ['ptr', EXTERNAL_MEMORY_IMAGE_CREATE.pNext, info.pNext],
    ['u32', EXTERNAL_MEMORY_IMAGE_CREATE.handleTypes, info.handleTypes],
  ])

export const write_import_memory_fd = (ptr, info) =>
  write(ptr, IMPORT_MEMORY_FD.size, [
    ['u32', IMPORT_MEMORY_FD.sType, ST.importMemoryFd],
    ['ptr', IMPORT_MEMORY_FD.pNext, null],
    ['u32', IMPORT_MEMORY_FD.handleType, info.handleType],
    ['i32', IMPORT_MEMORY_FD.fd, info.fd],
  ])

export const write_memory_fd_properties = (ptr) =>
  write(ptr, MEMORY_FD_PROPERTIES.size, [
    ['u32', MEMORY_FD_PROPERTIES.sType, ST.memoryFdProperties],
    ['ptr', MEMORY_FD_PROPERTIES.pNext, null],
    ['u32', MEMORY_FD_PROPERTIES.bits, 0],
  ])

export const write_memory_get_fd = (ptr, info) =>
  write(ptr, MEMORY_GET_FD.size, [
    ['u32', MEMORY_GET_FD.sType, ST.memoryGetFd],
    ['ptr', MEMORY_GET_FD.pNext, null],
    ['u64', MEMORY_GET_FD.memory, info.memory],
    ['u32', MEMORY_GET_FD.handleType, info.handleType],
  ])

export const write_export_memory_allocate = (ptr, handleTypes) =>
  write(ptr, EXPORT_MEMORY_ALLOCATE.size, [
    ['u32', EXPORT_MEMORY_ALLOCATE.sType, ST.exportMemoryAllocate],
    ['ptr', EXPORT_MEMORY_ALLOCATE.pNext, null],
    ['u32', EXPORT_MEMORY_ALLOCATE.handleTypes, handleTypes],
  ])

export const write_drm_modifier_explicit = (ptr, info) =>
  write(ptr, DRM_MODIFIER_EXPLICIT.size, [
    ['u32', DRM_MODIFIER_EXPLICIT.sType, ST.drmModifierExplicit],
    ['ptr', DRM_MODIFIER_EXPLICIT.pNext, null],
    ['u64', DRM_MODIFIER_EXPLICIT.modifier, info.modifier],
    ['u32', DRM_MODIFIER_EXPLICIT.planeCount, info.planeCount ?? 1],
    ['ptr', DRM_MODIFIER_EXPLICIT.layouts, info.layouts],
  ])

export const write_drm_modifier_list = (ptr, info) =>
  write(ptr, DRM_MODIFIER_LIST.size, [
    ['u32', DRM_MODIFIER_LIST.sType, S_TYPE_DRM_MODIFIER_LIST],
    ['ptr', DRM_MODIFIER_LIST.pNext, null],
    ['u32', DRM_MODIFIER_LIST.count, info.count ?? 1],
    ['ptr', DRM_MODIFIER_LIST.modifiers, info.modifiers],
  ])

export const write_subresource_layout = (ptr, layout) =>
  write(ptr, SUBRESOURCE_LAYOUT.size, [
    ['u64', SUBRESOURCE_LAYOUT.offset, layout.offset],
    ['u64', SUBRESOURCE_LAYOUT.bytes, layout.bytes],
    ['u64', SUBRESOURCE_LAYOUT.rowPitch, layout.rowPitch],
    ['u64', SUBRESOURCE_LAYOUT.arrayPitch, layout.arrayPitch ?? 0],
    ['u64', SUBRESOURCE_LAYOUT.depthPitch, layout.depthPitch ?? 0],
  ])

export const read_properties = async (ptr) => {
  const view = await read(ptr, PROPERTIES.size)
  return {
    apiVersion: view.getUint32(PROPERTIES.apiVersion, true),
    driverVersion: view.getUint32(PROPERTIES.driverVersion, true),
    vendorID: view.getUint32(PROPERTIES.vendorID, true),
    deviceID: view.getUint32(PROPERTIES.deviceID, true),
    deviceType: view.getUint32(PROPERTIES.deviceType, true),
    deviceName: text_at(view, PROPERTIES.deviceName, 256),
  }
}

export const read_memory_requirements = async (ptr) => {
  const view = await read(ptr, MEMORY_REQUIREMENTS.size)
  return {
    bytes: view.getBigUint64(MEMORY_REQUIREMENTS.bytes, true),
    alignment: view.getBigUint64(MEMORY_REQUIREMENTS.alignment, true),
    bits: view.getUint32(MEMORY_REQUIREMENTS.bits, true),
  }
}

export const read_memory_fd_properties = async (ptr) => {
  const view = await read(ptr, MEMORY_FD_PROPERTIES.size)
  return view.getUint32(MEMORY_FD_PROPERTIES.bits, true)
}

export const read_memory_properties = async (ptr) => {
  const view = await read(ptr, MEMORY_PROPERTIES.size)
  const typeCount = view.getUint32(MEMORY_PROPERTIES.typeCount, true)
  const heapCount = view.getUint32(MEMORY_PROPERTIES.heapCount, true)
  const types = []
  const heaps = []
  for (let i = 0; i < typeCount; i++) {
    const base = MEMORY_PROPERTIES.types + i * 8
    types.push({ flags: view.getUint32(base, true), heapIndex: view.getUint32(base + 4, true) })
  }
  for (let i = 0; i < heapCount; i++) {
    const base = MEMORY_PROPERTIES.heaps + i * 16
    heaps.push({ size: view.getBigUint64(base, true), flags: view.getUint32(base + 8, true) })
  }
  return { types, heaps }
}

export const read_subresource_layout = async (ptr) => {
  const view = await read(ptr, SUBRESOURCE_LAYOUT.size)
  return {
    offset: view.getBigUint64(SUBRESOURCE_LAYOUT.offset, true),
    bytes: view.getBigUint64(SUBRESOURCE_LAYOUT.bytes, true),
    rowPitch: view.getBigUint64(SUBRESOURCE_LAYOUT.rowPitch, true),
  }
}

export const read_queue_family_at = (view, base) => ({
  flags: view.getUint32(base + QUEUE_FAMILY.flags, true),
  count: view.getUint32(base + QUEUE_FAMILY.count, true),
})

export const read_extension_at = (view, base) => ({
  name: text_at(view, base + EXTENSION_PROPERTIES.name, 256),
  specVersion: view.getUint32(base + EXTENSION_PROPERTIES.specVersion, true),
})
