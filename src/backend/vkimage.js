// vkimage — Vulkan image allocation plus dmabuf import/export. Handles are raw
// pointer-sized values passed as i64, which is ABI-identical to a ptr argument.

import { load_shim, NULL, read_bytes } from './shim.js'
import * as V from './vkstructs.js'

export const HANDLE_TYPE_DMA_BUF = 0x200
export const IMAGE_TILING_OPTIMAL = 0
export const IMAGE_TILING_LINEAR = 1
export const IMAGE_TILING_DRM_MODIFIER = 1000158000
export const USAGE_TRANSFER_SRC = 0x1
export const USAGE_TRANSFER_DST = 0x2
export const USAGE_SAMPLED = 0x4
export const USAGE_COLOR_ATTACHMENT = 0x10
// The export image is KMS-scanned, so it must stay linear and dma-buf
// exportable; rendering directly into it also requires COLOR_ATTACHMENT.
export const SCANOUT_USAGE = USAGE_TRANSFER_SRC | USAGE_TRANSFER_DST | USAGE_COLOR_ATTACHMENT
export const IMPORT_USAGE = USAGE_TRANSFER_SRC | USAGE_TRANSFER_DST | USAGE_SAMPLED
export const LAYOUT_UNDEFINED = 0
export const LAYOUT_TRANSFER_SRC = 6
export const LAYOUT_TRANSFER_DST = 7
export const MEMORY_DEVICE_LOCAL = 0x1
export const VK_FORMAT_B8G8R8A8_UNORM = 44
export const VK_FORMAT_R8G8B8A8_UNORM = 37
export const VK_FORMAT_A2R10G10B10_UNORM_PACK32 = 58

const fourcc = (a, b, c, d) => a | (b << 8) | (c << 16) | (d << 24)
const FORMATS = new Map([
  [fourcc(0x41, 0x52, 0x32, 0x34), VK_FORMAT_B8G8R8A8_UNORM],
  [fourcc(0x58, 0x52, 0x32, 0x34), VK_FORMAT_B8G8R8A8_UNORM],
  [fourcc(0x41, 0x42, 0x32, 0x34), VK_FORMAT_R8G8B8A8_UNORM],
  [fourcc(0x58, 0x42, 0x32, 0x34), VK_FORMAT_R8G8B8A8_UNORM],
  [fourcc(0x41, 0x52, 0x33, 0x30), VK_FORMAT_A2R10G10B10_UNORM_PACK32],
])

const format_of = (drmFormat) => FORMATS.get(drmFormat) ?? null

const read_u64 = async (ptr) => {
  const bytes = await read_bytes(ptr, 8)
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true)
}

const read_i32 = async (ptr) => {
  const bytes = await read_bytes(ptr, 4)
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0, true)
}

const entry = async (ctx, name, signature) => {
  const callable = await ctx.loader.resolve(ctx.instance, name, signature)
  if (callable === null) throw new Error(`dominux: Vulkan entry point ${name} is unavailable`)
  return callable
}

const choose_memory_type = (properties, bits, required) => {
  for (let index = 0; index < properties.types.length; index++) {
    if ((bits & (1 << index)) === 0) continue
    if ((properties.types[index].flags & required) !== required) continue
    return index
  }
  return -1
}

const external_memory_ready = (ctx, formatModifier = false) => {
  if (!ctx.extensions.has('VK_EXT_external_memory_dma_buf')) return new Error('dominux: VK_EXT_external_memory_dma_buf is absent')
  if (!ctx.extensions.has('VK_KHR_external_memory_fd')) return new Error('dominux: VK_KHR_external_memory_fd is absent')
  if (formatModifier && !ctx.extensions.has('VK_EXT_image_drm_format_modifier')) {
    return new Error('dominux: VK_EXT_image_drm_format_modifier is absent')
  }
  return null
}

const create_image = async (ctx, shim, info) => {
  const createInfo = await shim.alloc(V.IMAGE_CREATE.size)
  await V.write_image_create(createInfo, info)
  const out = await shim.alloc(8)
  const create = await entry(ctx, 'vkCreateImage', 'i32(i64, ptr, ptr, ptr)')
  const result = await create(ctx.device, createInfo, NULL, out)
  if (result !== 0) return new Error(`dominux: vkCreateImage failed (VkResult ${result})`)
  const handle = await read_u64(out)
  const destroy = await entry(ctx, 'vkDestroyImage', 'void(i64, i64, ptr)')
  return { handle, destroy }
}

const the_minus_one = () => -1
const the_error = (error) => error
const as_null = () => null

const destroy_image = async (ctx, image) => {
  if (typeof image?.destroy !== 'function') return null
  await Promise.resolve().then(() => image.destroy(ctx.device, image.handle, NULL)).catch(the_error)
  return null
}

const free_memory = async (ctx, memory) => {
  const free = await Promise.resolve()
    .then(() => ctx.loader.resolve(ctx.instance, 'vkFreeMemory', 'void(i64, i64, ptr)'))
    .catch(as_null)
  if (free !== null && free !== undefined) {
    await Promise.resolve().then(() => free(ctx.device, memory, NULL)).catch(the_error)
  }
  return null
}

const allocate_image_memory = async (ctx, shim, image, pNext, required) => {
  const requirements = await shim.alloc(V.MEMORY_REQUIREMENTS.size)
  const getRequirements = await entry(ctx, 'vkGetImageMemoryRequirements', 'void(i64, i64, ptr)')
  await getRequirements(ctx.device, image.handle, requirements)
  const limits = await V.read_memory_requirements(requirements)
  const typeIndex = choose_memory_type(ctx.memoryProperties, limits.bits, required)
  if (typeIndex < 0) return new Error('dominux: no Vulkan memory type for the image')
  const allocateInfo = await shim.alloc(V.MEMORY_ALLOCATE.size)
  await V.write_memory_allocate(allocateInfo, { pNext, bytes: limits.bytes, typeIndex })
  const out = await shim.alloc(8)
  const allocate = await entry(ctx, 'vkAllocateMemory', 'i32(i64, ptr, ptr, ptr)')
  const result = await allocate(ctx.device, allocateInfo, NULL, out)
  if (result !== 0) return new Error(`dominux: vkAllocateMemory failed (VkResult ${result})`)
  const memory = await read_u64(out)
  const bind = await entry(ctx, 'vkBindImageMemory', 'i32(i64, i64, i64, i64)')
  if ((await bind(ctx.device, image.handle, memory, 0n)) !== 0) {
    await free_memory(ctx, memory)
    return new Error('dominux: vkBindImageMemory failed')
  }
  return memory
}

export const owned_image = async (ctx, info) => {
  const shim = await load_shim()
  const image = await create_image(ctx, shim, info)
  if (image instanceof Error) return image
  const memory = await allocate_image_memory(ctx, shim, image, NULL, MEMORY_DEVICE_LOCAL)
  if (memory instanceof Error) {
    await destroy_image(ctx, image)
    return memory
  }
  return {
    ...image, memory, width: info.width, height: info.height, format: info.format, usage: info.usage,
    layout: LAYOUT_UNDEFINED, context: ctx,
  }
}

const close_unused = async (shim, fd) => {
  if (!(fd >= 0)) return null
  const size = await Promise.resolve().then(() => shim.fd_size(fd)).catch(the_minus_one)
  if (size >= 0) await Promise.resolve().then(() => shim.close(fd)).catch(the_error)
  return null
}

const modifier_chain = async (shim, explicit, modifierValue, stride, height, offset) => {
  if (!explicit) return null
  const layout = await shim.alloc(V.SUBRESOURCE_LAYOUT.size)
  await V.write_subresource_layout(layout, { offset, bytes: BigInt(stride * height), rowPitch: BigInt(stride) })
  const modifier = await shim.alloc(V.DRM_MODIFIER_EXPLICIT.size)
  await V.write_drm_modifier_explicit(modifier, { modifier: BigInt(modifierValue), planeCount: 1, layouts: layout })
  return modifier
}

const import_chain = async (shim, spec) => {
  if (!spec.modifierTiling) return null
  if (spec.explicitLayout) return modifier_chain(shim, true, spec.modifierValue, spec.stride, spec.height, spec.offset)
  return modifier_list_chain(shim, spec.modifierValue)
}

const modifier_list_chain = async (shim, modifierValue) => {
  const modifiers = await shim.alloc(8)
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(modifierValue), true)
  await shim.write_bytes(modifiers, bytes)
  const list = await shim.alloc(V.DRM_MODIFIER_LIST.size)
  await V.write_drm_modifier_list(list, { count: 1, modifiers })
  return list
}

const query_layout = async (ctx, shim, image) => {
  const subresource = await shim.alloc(V.IMAGE_SUBRESOURCE.size)
  await V.write_image_subresource(subresource, { aspect: 1 })
  const layoutPtr = await shim.alloc(V.SUBRESOURCE_LAYOUT.size)
  const getLayout = await ctx.loader.resolve(ctx.instance, 'vkGetImageSubresourceLayout', 'void(i64, i64, ptr, ptr)')
  if (getLayout === null || getLayout === undefined) {
    return new Error('dominux: vkGetImageSubresourceLayout is unavailable')
  }
  await getLayout(ctx.device, image.handle, subresource, layoutPtr)
  return V.read_subresource_layout(layoutPtr)
}

const fail_import = async (ctx, shim, image, memory, source_fd, error) => {
  if (image !== null) await destroy_image(ctx, image)
  if (memory !== null && memory !== undefined) await free_memory(ctx, memory)
  await close_unused(shim, source_fd)
  return error
}

const stride_matches = async (ctx, shim, image, stride) => {
  const layout = await query_layout(ctx, shim, image)
  if (layout instanceof Error) return { error: layout }
  if (layout.rowPitch === BigInt(stride)) return { layout }
  return { error: new Error(`dominux: imported dmabuf rowPitch ${layout.rowPitch} does not match stride ${stride}`) }
}

export const import_dmabuf = async (surface, fd, width, height, stride, format, modifierValue = 0n, offset = 0n, options = {}) => {
  const ctx = surface
  const vkFormat = format_of(format)
  if (vkFormat === null) return new Error(`dominux: no VkFormat for DRM format 0x${Number(format).toString(16)}`)
  const modifierTiling = options.tiling === IMAGE_TILING_DRM_MODIFIER || modifierValue !== 0n
  const explicitLayout = modifierTiling && (options.explicitLayout ?? modifierValue === 0n)
  const missing = external_memory_ready(ctx, modifierTiling)
  if (missing !== null) return missing
  const shim = await load_shim()
  // A successful Vulkan import takes ownership of the descriptor and the
  // driver closes it, so the server keeps its own duplicate for later use.
  const source_fd = await Promise.resolve().then(() => shim.dup(fd)).catch(the_minus_one)
  if (!(source_fd >= 0)) return new Error('dominux: cannot duplicate the dmabuf descriptor')
  const usage = options.usage ?? IMPORT_USAGE
  const tiling = modifierTiling ? IMAGE_TILING_DRM_MODIFIER : (options.tiling ?? IMAGE_TILING_LINEAR)
  const chain = await import_chain(shim, { modifierTiling, explicitLayout, modifierValue, stride, height, offset })
  const external = await shim.alloc(V.EXTERNAL_MEMORY_IMAGE_CREATE.size)
  await V.write_external_memory_image_create(external, { handleTypes: HANDLE_TYPE_DMA_BUF, pNext: chain })
  const image = await create_image(ctx, shim, {
    width, height, format: vkFormat, tiling, usage, pNext: external, initialLayout: LAYOUT_UNDEFINED,
  })
  if (image instanceof Error) return fail_import(ctx, shim, null, null, source_fd, image)
  if (options.checkStride === true) {
    const checked = await stride_matches(ctx, shim, image, stride)
    if (checked.error !== undefined) return fail_import(ctx, shim, image, null, source_fd, checked.error)
  }
  const fdProperties = await shim.alloc(V.MEMORY_FD_PROPERTIES.size)
  await V.write_memory_fd_properties(fdProperties)
  const getFdProperties = await entry(ctx, 'vkGetMemoryFdPropertiesKHR', 'i32(i64, i32, i32, ptr)')
  const fdResult = await getFdProperties(ctx.device, HANDLE_TYPE_DMA_BUF, source_fd, fdProperties)
  if (fdResult !== 0) {
    return fail_import(ctx, shim, image, null, source_fd, new Error(`dominux: vkGetMemoryFdPropertiesKHR failed (VkResult ${fdResult})`))
  }
  const fdBits = await V.read_memory_fd_properties(fdProperties)
  const requirements = await shim.alloc(V.MEMORY_REQUIREMENTS.size)
  const getRequirements = await entry(ctx, 'vkGetImageMemoryRequirements', 'void(i64, i64, ptr)')
  await getRequirements(ctx.device, image.handle, requirements)
  const limits = await V.read_memory_requirements(requirements)
  const typeIndex = choose_memory_type(ctx.memoryProperties, limits.bits & fdBits, 0)
  if (typeIndex < 0) {
    return fail_import(ctx, shim, image, null, source_fd, new Error('dominux: no memory type for the imported dmabuf'))
  }
  const importInfo = await shim.alloc(V.IMPORT_MEMORY_FD.size)
  await V.write_import_memory_fd(importInfo, { handleType: HANDLE_TYPE_DMA_BUF, fd: source_fd })
  const allocateInfo = await shim.alloc(V.MEMORY_ALLOCATE.size)
  await V.write_memory_allocate(allocateInfo, { pNext: importInfo, bytes: limits.bytes, typeIndex })
  const out = await shim.alloc(8)
  const allocate = await entry(ctx, 'vkAllocateMemory', 'i32(i64, ptr, ptr, ptr)')
  const result = await allocate(ctx.device, allocateInfo, NULL, out)
  if (result !== 0) {
    return fail_import(ctx, shim, image, null, source_fd, new Error(`dominux: vkAllocateMemory (import) failed (VkResult ${result})`))
  }
  const memory = await read_u64(out)
  const bind = await entry(ctx, 'vkBindImageMemory', 'i32(i64, i64, i64, i64)')
  if ((await bind(ctx.device, image.handle, memory, 0n)) !== 0) {
    return fail_import(ctx, shim, image, memory, source_fd, new Error('dominux: vkBindImageMemory (import) failed'))
  }
  return {
    handle: image.handle, destroy: image.destroy, memory, width, height, stride,
    format: vkFormat, drmFormat: format, usage, tiling, layout: LAYOUT_UNDEFINED, imported: true, context: ctx,
  }
}

export const export_dmabuf = async (image) => {
  const ctx = image.context
  const missing = external_memory_ready(ctx)
  if (missing !== null) return missing
  const shim = await load_shim()
  const info = await shim.alloc(V.MEMORY_GET_FD.size)
  await V.write_memory_get_fd(info, { memory: image.memory, handleType: HANDLE_TYPE_DMA_BUF })
  const out = await shim.alloc(4)
  const getFd = await entry(ctx, 'vkGetMemoryFdKHR', 'i32(i64, ptr, ptr)')
  const result = await getFd(ctx.device, info, out)
  if (result !== 0) return new Error(`dominux: vkGetMemoryFdKHR failed (VkResult ${result})`)
  return { fd: await read_i32(out), width: image.width, height: image.height, stride: image.stride ?? 0, format: image.format, memory: image.memory }
}

export const create_scanout_image = async (surface, width, height, format, modifierValue = null) => {
  const ctx = surface
  const vkFormat = format_of(format)
  if (vkFormat === null) return new Error(`dominux: no VkFormat for DRM format 0x${Number(format).toString(16)}`)
  const formatted = modifierValue !== null && modifierValue !== undefined
  const missing = external_memory_ready(ctx, formatted)
  if (missing !== null) return missing
  const shim = await load_shim()
  const external = await shim.alloc(V.EXTERNAL_MEMORY_IMAGE_CREATE.size)
  const stride = width * 4
  const tiling = formatted ? IMAGE_TILING_DRM_MODIFIER : IMAGE_TILING_LINEAR
  const chain = await modifier_chain(shim, formatted, modifierValue ?? 0n, stride, height, 0)
  await V.write_external_memory_image_create(external, { handleTypes: HANDLE_TYPE_DMA_BUF, pNext: chain })
  const image = await create_image(ctx, shim, {
    width, height, format: vkFormat, tiling,
    usage: SCANOUT_USAGE,
    pNext: external, initialLayout: LAYOUT_UNDEFINED,
  })
  if (image instanceof Error) return image
  const exportInfo = await shim.alloc(V.EXPORT_MEMORY_ALLOCATE.size)
  await V.write_export_memory_allocate(exportInfo, HANDLE_TYPE_DMA_BUF)
  const memory = await allocate_image_memory(ctx, shim, image, exportInfo, 0)
  if (memory instanceof Error) {
    await destroy_image(ctx, image)
    return memory
  }
  const subresource = await shim.alloc(V.IMAGE_SUBRESOURCE.size)
  await V.write_image_subresource(subresource, { aspect: 1 })
  const layoutPtr = await shim.alloc(V.SUBRESOURCE_LAYOUT.size)
  const getLayout = await entry(ctx, 'vkGetImageSubresourceLayout', 'void(i64, i64, ptr, ptr)')
  await getLayout(ctx.device, image.handle, subresource, layoutPtr)
  const layout = await V.read_subresource_layout(layoutPtr)
  const record = {
    handle: image.handle, destroy: image.destroy, memory, width, height, usage: SCANOUT_USAGE,
    stride: Number(layout.rowPitch), bytes: Number(layout.bytes), format: vkFormat, drmFormat: format,
    layout: LAYOUT_UNDEFINED, scanout: true, context: ctx,
  }
  const exported = await export_dmabuf(record)
  return exported instanceof Error ? exported : { ...record, fd: exported.fd }
}
