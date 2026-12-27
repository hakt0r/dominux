// vulkan — the dynamic loader and instance/device bring-up. Image and render
// entry points are re-exported from vkimage.js and vkrender.js.

import { dlopen, callPointer, isPointer, pointerHandle } from 'rt:ffi'
import { readFile } from 'rt:io'
import { load_shim, NULL, read_bytes, write_bytes } from './shim.js'
import * as V from './vkstructs.js'

const API_VERSION_1_0 = (1 << 22) | (0 << 12)
const QUEUE_GRAPHICS = 0x1
const QUEUE_COMPUTE = 0x2
const REQUIRED_DEVICE_EXTENSIONS = Object.freeze([
  'VK_EXT_external_memory_dma_buf',
  'VK_KHR_external_memory_fd',
])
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
const PCI_SLOT = /^PCI_SLOT_NAME=([0-9a-fA-F]{4}):([0-9a-fA-F]{2}):([0-9a-fA-F]{2})\.([0-9a-fA-F])$/m

const the_error = (error) => error
const present = (value) => value !== undefined && value !== null
const hex_id = (value) => (present(value) ? `0x${Number(value).toString(16)}` : '?')

const extension_set = (device) => (device.extensions instanceof Set ? device.extensions : new Set(device.extensions ?? []))

const normalize_uuid = (value) => {
  if (typeof value !== 'string') return null
  const clean = value.replace(/-/g, '').toLowerCase()
  return clean.length > 0 ? clean : null
}

const card_matches = (device, card) => {
  if (card === null || card === undefined) return true
  if (present(card.vendor) && Number(device.vendorID) !== Number(card.vendor)) return false
  if (present(card.device) && Number(device.deviceID) !== Number(card.device)) return false
  if (present(card.pciBus) && present(device.pciBus)) {
    if (Number(device.pciBus) !== Number(card.pciBus)) return false
    if (present(card.pciDevice) && present(device.pciDevice) &&
        Number(device.pciDevice) !== Number(card.pciDevice)) return false
    if (present(card.pciFunction) && present(device.pciFunction) &&
        Number(device.pciFunction) !== Number(card.pciFunction)) return false
  }
  const wanted = normalize_uuid(card.deviceUUID)
  return wanted === null || normalize_uuid(device.deviceUUID) === wanted
}

const card_label = (card) => {
  if (card === null || card === undefined) return 'any card'
  const ids = present(card.vendor) || present(card.device) ? `${hex_id(card.vendor)}:${hex_id(card.device)}` : null
  const pci = present(card.pciBus) ? `${card.pciBus}:${card.pciDevice ?? '?'}:${card.pciFunction ?? '?'}` : null
  const parts = [card.path, ids, pci, card.deviceUUID].filter(present)
  return parts.length > 0 ? parts.map(String).join(' ') : 'card'
}

export const select_device = (devices, card = null) => {
  if (!Array.isArray(devices) || devices.length === 0) return new Error('dominux: Vulkan has no physical device')
  let graphics = false
  let dmabuf = false
  for (let index = 0; index < devices.length; index++) {
    const device = devices[index]
    const flags = Number(device.queueFlags ?? 0)
    if ((flags & QUEUE_GRAPHICS) === 0 || (flags & QUEUE_COMPUTE) === 0) continue
    graphics = true
    const extensions = extension_set(device)
    if (!REQUIRED_DEVICE_EXTENSIONS.every((name) => extensions.has(name))) continue
    dmabuf = true
    if (!card_matches(device, card)) continue
    return index
  }
  if (!graphics) return new Error('dominux: no Vulkan device has a GRAPHICS|COMPUTE queue family')
  if (!dmabuf) return new Error(`dominux: no Vulkan device supports ${REQUIRED_DEVICE_EXTENSIONS.join(', ')}`)
  return new Error(`dominux: no Vulkan device matches ${card_label(card)}`)
}

const parse_hex = (text) => {
  if (typeof text !== 'string') return null
  const value = Number.parseInt(text.trim(), 0)
  return Number.isNaN(value) ? null : value
}
const card_file = async (read, path) => {
  const value = await Promise.resolve().then(() => read(path, { encoding: 'utf8' })).catch(the_error)
  return typeof value === 'string' ? value : null
}
const parse_slot = (text) => {
  const match = typeof text === 'string' ? PCI_SLOT.exec(text) : null
  if (match === null) return {}
  return {
    pciDomain: Number.parseInt(match[1], 16), pciBus: Number.parseInt(match[2], 16),
    pciDevice: Number.parseInt(match[3], 16), pciFunction: Number.parseInt(match[4], 16),
  }
}
const card_attr = async (read, prefix, name) =>
  prefix ? parse_hex(await card_file(read, `${prefix}/device/${name}`)) : null

const DRM_CARD = /\/dev\/dri\/(card\d+)$/
const sysfs_prefix = (path) => {
  const match = typeof path === 'string' ? DRM_CARD.exec(path) : null
  return match === null ? path : `/sys/class/drm/${match[1]}`
}

export const read_card_identity = async (card, { read = readFile } = {}) => {
  if (card === null || card === undefined) return null
  const path = typeof card === 'string' ? card : card.path
  const given = typeof card === 'object' ? card : {}
  const prefix = sysfs_prefix(typeof path === 'string' ? path : null)
  const vendor = given.vendor ?? given.vendorID ?? await card_attr(read, prefix, 'vendor')
  const device = given.device ?? given.deviceID ?? await card_attr(read, prefix, 'device')
  const slot = prefix && !present(given.pciBus) ? parse_slot(await card_file(read, `${prefix}/device/uevent`)) : {}
  return {
    ...given,
    path: path ?? given.path,
    vendor: vendor ?? undefined,
    device: device ?? undefined,
    pciBus: given.pciBus ?? slot.pciBus,
    pciDevice: given.pciDevice ?? slot.pciDevice,
    pciFunction: given.pciFunction ?? slot.pciFunction,
  }
}

const to_handle = (value) => (typeof value === 'bigint' ? value : BigInt(value ?? 0))
const read_view = async (ptr, size) => {
  const bytes = await read_bytes(ptr, size)
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}
const read_u64 = async (ptr) => (await read_view(ptr, 8)).getBigUint64(0, true)
const read_i32 = async (ptr) => (await read_view(ptr, 4)).getInt32(0, true)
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

const extension_names = async (counter, shim, args) => {
  const countPtr = await shim.alloc(4)
  await counter(...args, countPtr, NULL)
  const count = await read_i32(countPtr)
  if (count <= 0) return new Set()
  const list = await shim.alloc(count * V.EXTENSION_PROPERTIES.size)
  await counter(...args, countPtr, list)
  const bytes = await read_bytes(list, count * V.EXTENSION_PROPERTIES.size)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return new Set(Array.from({ length: count }, (_, i) => V.read_extension_at(view, i * V.EXTENSION_PROPERTIES.size).name))
}

const instance_extensions = async (loader, shim) => {
  const counter = await must(loader, null, 'vkEnumerateInstanceExtensionProperties', 'i32(ptr, ptr, ptr)')
  return extension_names(counter, shim, [NULL])
}

const device_extensions = async (loader, instance, shim, physicalDevice) => {
  const counter = await must(loader, instance, 'vkEnumerateDeviceExtensionProperties', 'i32(i64, ptr, ptr, ptr)')
  return extension_names(counter, shim, [physicalDevice, NULL])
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

const describe_devices = async (loader, instance, shim, devices) => {
  const records = []
  const families = []
  const properties = []
  for (const device of devices) {
    const family = await queue_family_for(loader, instance, shim, device)
    const props = await device_properties(loader, instance, shim, device)
    const extensions = await device_extensions(loader, instance, shim, device)
    families.push(family)
    properties.push(props)
    records.push({
      ...props,
      queueFlags: family === null ? 0 : (QUEUE_GRAPHICS | QUEUE_COMPUTE),
      extensions,
    })
  }
  return { records, families, properties }
}

export const create_vulkan = async ({ enableValidation = false, card = null, read = readFile } = {}) => {
  const loader = await load_vulkan()
  const shim = await load_shim()
  const identity = await read_card_identity(card, { read })
  if (identity !== null && !present(identity.vendor) && !present(identity.device) &&
      !present(identity.pciBus) && normalize_uuid(identity.deviceUUID) === null) {
    throw new Error(`dominux: cannot identify Vulkan card ${card_label(identity)}`)
  }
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
  const described = await describe_devices(loader, instance, shim, devices)
  const chosen = select_device(described.records, identity)
  if (chosen instanceof Error) throw chosen
  const physicalDevice = devices[chosen]
  const queueFamily = described.families[chosen]
  const properties = described.properties[chosen]
  const extensions = described.records[chosen].extensions
  console.log(`dominux: Vulkan device ${properties.deviceName} ` +
    `(${hex_id(properties.vendorID)}:${hex_id(properties.deviceID)}) card ${identity?.path ?? 'unspecified'}`)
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
