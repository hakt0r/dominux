// vulkan — the dynamic loader and instance/device bring-up. Image and render
// entry points are re-exported from vkimage.js and vkrender.js.

import { dlopen, callPointer, isPointer, pointerHandle } from 'rt:ffi'
import { load_shim, NULL, read_bytes, write_bytes } from './shim.js'
import * as V from './vkstructs.js'

const API_VERSION_1_0 = (1 << 22) | (0 << 12)
const QUEUE_GRAPHICS = 0x1
const QUEUE_COMPUTE = 0x2

const INSTANCE_EXTENSIONS = Object.freeze([
  'VK_KHR_get_physical_device_properties2',
  'VK_KHR_external_memory_capabilities',
])
const DEVICE_EXTENSIONS = Object.freeze([
  'VK_KHR_external_memory',
  'VK_KHR_external_memory_fd',
  'VK_EXT_external_memory_dma_buf',
  'VK_KHR_image_format_list',
  'VK_KHR_bind_memory2',
  'VK_KHR_maintenance1',
  'VK_KHR_get_memory_requirements2',
  'VK_KHR_sampler_ycbcr_conversion',
  'VK_EXT_image_drm_format_modifier',
])

const to_handle = (value) => (typeof value === 'bigint' ? value : BigInt(value ?? 0))

const read_u64 = async (ptr) => {
  const bytes = await read_bytes(ptr, 8)
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true)
}

const read_i32 = async (ptr) => {
  const bytes = await read_bytes(ptr, 4)
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0, true)
}

const put_ptr = async (shim, ptr, offset, value) => shim.poke_ptr(ptr, offset, value)

const cstring_alloc = async (shim, text) => {
  const bytes = new TextEncoder().encode(`${text}\0`)
  const ptr = await shim.alloc(bytes.length)
  await write_bytes(ptr, bytes)
  return ptr
}

const string_table = async (shim, names) => {
  const pointers = []
  for (const name of names) pointers.push(await cstring_alloc(shim, name))
  const array = await shim.alloc(Math.max(1, pointers.length * 8))
  for (let index = 0; index < pointers.length; index++) await put_ptr(shim, array, index * 8, pointers[index])
  return { pointer: array, pointers }
}

let loading = null

const no_symbol = () => null

const open_loader = async () => {
  const lib = await dlopen('libvulkan.so.1').catch((error) => {
    throw new Error(`dominux: cannot load libvulkan.so.1: ${error.message}`)
  })
  const gipa_null = await lib.symbol('vkGetInstanceProcAddr', 'ptr(ptr, str)').catch((error) => {
    throw new Error(`dominux: cannot resolve vkGetInstanceProcAddr: ${error.message}`)
  })
  const fallback_gipa = () => gipa_null
  const gipa_raw = await lib.symbol('vkGetInstanceProcAddr', 'ptr(i64, str)').catch(fallback_gipa)
  const cache = new Map()
  const resolve = async (instance, name, signature) => {
    if (cache.has(name)) return cache.get(name)
    const address = instance === null ? await gipa_null.call(NULL, name) : await gipa_raw.call(to_handle(instance), name)
    if (isPointer(address) && pointerHandle(address) !== 0) {
      const callable = (...args) => callPointer(lib.id, address, signature, args)
      cache.set(name, callable)
      return callable
    }
    const symbol = await lib.symbol(name, signature).catch(no_symbol)
    if (symbol === null) return null
    const callable = (...args) => symbol.call(...args)
    cache.set(name, callable)
    return callable
  }
  return { lib, resolve }
}

export const load_vulkan = () => {
  if (loading === null) {
    loading = open_loader().catch((error) => {
      loading = null
      throw error
    })
  }
  return loading
}

const must = async (loader, instance, name, signature) => {
  const callable = await loader.resolve(instance, name, signature)
  if (callable === null) throw new Error(`dominux: Vulkan entry point ${name} is unavailable`)
  return callable
}

const instance_extensions = async (loader, shim) => {
  const counter = await must(loader, null, 'vkEnumerateInstanceExtensionProperties', 'i32(ptr, ptr, ptr)')
  const countPtr = await shim.alloc(4)
  await counter(NULL, countPtr, NULL)
  const count = await read_i32(countPtr)
  if (count <= 0) return new Set()
  const list = await shim.alloc(count * V.EXTENSION_PROPERTIES.size)
  await counter(NULL, countPtr, list)
  const bytes = await read_bytes(list, count * V.EXTENSION_PROPERTIES.size)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return new Set(Array.from({ length: count }, (_, i) => V.read_extension_at(view, i * V.EXTENSION_PROPERTIES.size).name))
}

const device_extensions = async (loader, instance, shim, physicalDevice) => {
  const counter = await must(loader, instance, 'vkEnumerateDeviceExtensionProperties', 'i32(i64, ptr, ptr, ptr)')
  const countPtr = await shim.alloc(4)
  await counter(physicalDevice, NULL, countPtr, NULL)
  const count = await read_i32(countPtr)
  if (count <= 0) return new Set()
  const list = await shim.alloc(count * V.EXTENSION_PROPERTIES.size)
  await counter(physicalDevice, NULL, countPtr, list)
  const bytes = await read_bytes(list, count * V.EXTENSION_PROPERTIES.size)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return new Set(Array.from({ length: count }, (_, i) => V.read_extension_at(view, i * V.EXTENSION_PROPERTIES.size).name))
}

const physical_devices = async (loader, shim, instance) => {
  const enumerate = await must(loader, instance, 'vkEnumeratePhysicalDevices', 'i32(i64, ptr, ptr)')
  const countPtr = await shim.alloc(4)
  await enumerate(instance, countPtr, NULL)
  const count = await read_i32(countPtr)
  if (count <= 0) return []
  const list = await shim.alloc(count * 8)
  await enumerate(instance, countPtr, list)
  const bytes = await read_bytes(list, count * 8)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({ length: count }, (_, i) => view.getBigUint64(i * 8, true))
}

const queue_family_for = async (loader, instance, shim, physicalDevice) => {
  const get = await must(loader, instance, 'vkGetPhysicalDeviceQueueFamilyProperties', 'void(i64, ptr, ptr)')
  const countPtr = await shim.alloc(4)
  await get(physicalDevice, countPtr, NULL)
  const count = await read_i32(countPtr)
  if (count <= 0) return null
  const list = await shim.alloc(count * V.QUEUE_FAMILY.size)
  await get(physicalDevice, countPtr, list)
  const bytes = await read_bytes(list, count * V.QUEUE_FAMILY.size)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i < count; i++) {
    const family = V.read_queue_family_at(view, i * V.QUEUE_FAMILY.size)
    if ((family.flags & QUEUE_GRAPHICS) !== 0 && (family.flags & QUEUE_COMPUTE) !== 0) return i
  }
  return null
}

const device_properties = async (loader, instance, shim, physicalDevice) => {
  const get = await must(loader, instance, 'vkGetPhysicalDeviceProperties', 'void(i64, ptr)')
  const ptr = await shim.alloc(V.PROPERTIES.size)
  await get(physicalDevice, ptr)
  return V.read_properties(ptr)
}

export const create_vulkan = async ({ enableValidation = false } = {}) => {
  const loader = await load_vulkan()
  const shim = await load_shim()
  const available = await instance_extensions(loader, shim)
  const instanceExts = INSTANCE_EXTENSIONS.filter((name) => available.has(name))
  const extNames = await string_table(shim, instanceExts)
  const layers = enableValidation ? await string_table(shim, ['VK_LAYER_KHRONOS_validation']) : { pointer: NULL, pointers: [] }
  const appName = await cstring_alloc(shim, 'dominux')
  const engineName = await cstring_alloc(shim, 'dominux-compositor')
  const appInfo = await shim.alloc(V.APP_INFO.size)
  await V.write_application_info(appInfo, { appName, engineName, appVersion: 1, engineVersion: 1, apiVersion: API_VERSION_1_0 })
  const createInfo = await shim.alloc(V.INSTANCE_CREATE.size)
  await V.write_instance_create(createInfo, {
    appInfo,
    layerCount: layers.pointers.length,
    layerNames: layers.pointers.length > 0 ? layers.pointer : NULL,
    extCount: instanceExts.length,
    extNames: instanceExts.length > 0 ? extNames.pointer : NULL,
  })
  const createInstance = await must(loader, null, 'vkCreateInstance', 'i32(ptr, ptr, ptr)')
  const instanceOut = await shim.alloc(8)
  const instanceResult = await createInstance(createInfo, NULL, instanceOut)
  if (instanceResult !== 0) throw new Error(`dominux: vkCreateInstance failed (VkResult ${instanceResult})`)
  const instance = await read_u64(instanceOut)
  const devices = await physical_devices(loader, shim, instance)
  if (devices.length === 0) throw new Error('dominux: Vulkan has no physical device')
  let physicalDevice = null
  let queueFamily = null
  for (const device of devices) {
    const family = await queue_family_for(loader, instance, shim, device)
    if (family !== null) {
      physicalDevice = device
      queueFamily = family
      break
    }
  }
  if (physicalDevice === null) throw new Error('dominux: no Vulkan queue family supports GRAPHICS|COMPUTE')
  const properties = await device_properties(loader, instance, shim, physicalDevice)
  const extensions = await device_extensions(loader, instance, shim, physicalDevice)
  const deviceExts = DEVICE_EXTENSIONS.filter((name) => extensions.has(name))
  const deviceExtNames = await string_table(shim, deviceExts)
  const priority = await shim.alloc(4)
  const priorityBytes = new Uint8Array(4)
  new DataView(priorityBytes.buffer).setFloat32(0, 1, true)
  await write_bytes(priority, priorityBytes)
  const queueInfo = await shim.alloc(V.DEVICE_QUEUE_CREATE.size)
  await V.write_device_queue_create(queueInfo, { family: queueFamily, count: 1, priorities: priority })
  const deviceInfo = await shim.alloc(V.DEVICE_CREATE.size)
  await V.write_device_create(deviceInfo, {
    queueCount: 1,
    queueInfos: queueInfo,
    extCount: deviceExts.length,
    extNames: deviceExts.length > 0 ? deviceExtNames.pointer : NULL,
  })
  const createDevice = await must(loader, instance, 'vkCreateDevice', 'i32(i64, ptr, ptr, ptr)')
  const deviceOut = await shim.alloc(8)
  const deviceResult = await createDevice(physicalDevice, deviceInfo, NULL, deviceOut)
  if (deviceResult !== 0) throw new Error(`dominux: vkCreateDevice failed (VkResult ${deviceResult})`)
  const device = await read_u64(deviceOut)
  const getDeviceQueue = await must(loader, instance, 'vkGetDeviceQueue', 'void(i64, i32, i32, ptr)')
  const queueOut = await shim.alloc(8)
  await getDeviceQueue(device, queueFamily, 0, queueOut)
  const queue = await read_u64(queueOut)
  const getMemoryProperties = await must(loader, instance, 'vkGetPhysicalDeviceMemoryProperties', 'void(i64, ptr)')
  const memoryPtr = await shim.alloc(V.MEMORY_PROPERTIES.size)
  await getMemoryProperties(physicalDevice, memoryPtr)
  const memoryProperties = await V.read_memory_properties(memoryPtr)
  const createPool = await must(loader, instance, 'vkCreateCommandPool', 'i32(i64, ptr, ptr, ptr)')
  const poolInfo = await shim.alloc(V.COMMAND_POOL_CREATE.size)
  await V.write_command_pool_create(poolInfo, queueFamily)
  const poolOut = await shim.alloc(8)
  if ((await createPool(device, poolInfo, NULL, poolOut)) !== 0) throw new Error('dominux: vkCreateCommandPool failed')
  const commandPool = await read_u64(poolOut)
  const allocateBuffers = await must(loader, instance, 'vkAllocateCommandBuffers', 'i32(i64, ptr, ptr)')
  const bufferInfo = await shim.alloc(V.COMMAND_BUFFER_ALLOCATE.size)
  await V.write_command_buffer_allocate(bufferInfo, commandPool)
  const bufferOut = await shim.alloc(8)
  if ((await allocateBuffers(device, bufferInfo, bufferOut)) !== 0) throw new Error('dominux: vkAllocateCommandBuffers failed')
  const commandBuffer = await read_u64(bufferOut)
  const createFence = await must(loader, instance, 'vkCreateFence', 'i32(i64, ptr, ptr, ptr)')
  const fenceInfo = await shim.alloc(V.FENCE_CREATE.size)
  await V.write_fence_create(fenceInfo)
  const fenceOut = await shim.alloc(8)
  if ((await createFence(device, fenceInfo, NULL, fenceOut)) !== 0) throw new Error('dominux: vkCreateFence failed')
  const fence = await read_u64(fenceOut)
  const ctx = {
    loader,
    shim,
    instance,
    device,
    physicalDevice,
    queueFamily,
    queue,
    properties,
    deviceName: properties.deviceName,
    extensions,
    memoryProperties,
    commandPool,
    commandBuffer,
    fence,
    solidImages: new Map(),
    pendingOps: [],
    destroyed: false,
  }
  ctx.getQueue = () => queue
  ctx.resolve = (name, signature) => loader.resolve(instance, name, signature)
  ctx.destroy = async () => {
    if (ctx.destroyed) return
    ctx.destroyed = true
    const destroyFence = await loader.resolve(instance, 'vkDestroyFence', 'void(i64, i64, ptr)')
    if (destroyFence !== null) await destroyFence(device, fence, NULL)
    const destroyPool = await loader.resolve(instance, 'vkDestroyCommandPool', 'void(i64, i64, ptr)')
    if (destroyPool !== null) await destroyPool(device, commandPool, NULL)
    const destroyDevice = await loader.resolve(instance, 'vkDestroyDevice', 'void(i64, ptr)')
    if (destroyDevice !== null) await destroyDevice(device, NULL)
    const destroyInstance = await loader.resolve(instance, 'vkDestroyInstance', 'void(i64, ptr)')
    if (destroyInstance !== null) await destroyInstance(instance, NULL)
  }
  return ctx
}

export { import_dmabuf, export_dmabuf, create_scanout_image } from './vkimage.js'
export { composite, fill_rects, present } from './vkrender.js'
