// structs — descriptor, sampler, image-view, framebuffer, buffer and copy
// structs. Offsets checked against <vulkan/vulkan_core.h>.

import { write } from '../vkbase.js'
import { ST } from '../vkbase.js'

export const DESCRIPTOR_SET_LAYOUT_BINDING = Object.freeze({
  size: 24, binding: 0, type: 4, count: 8, stages: 12, immutable: 16,
})
export const DESCRIPTOR_SET_LAYOUT_CREATE = Object.freeze({
  size: 32, sType: 0, pNext: 8, flags: 16, count: 20, bindings: 24,
})
export const PUSH_CONSTANT_RANGE = Object.freeze({ size: 12, stages: 0, offset: 4, bytes: 8 })
export const PIPELINE_LAYOUT_CREATE = Object.freeze({
  size: 48, sType: 0, pNext: 8, flags: 16, setCount: 20, sets: 24, rangeCount: 32, ranges: 40,
})
export const DESCRIPTOR_POOL_SIZE = Object.freeze({ size: 8, type: 0, count: 4 })
export const DESCRIPTOR_POOL_CREATE = Object.freeze({
  size: 40, sType: 0, pNext: 8, flags: 16, maxSets: 20, sizeCount: 24, sizes: 32,
})
export const DESCRIPTOR_SET_ALLOCATE = Object.freeze({
  size: 40, sType: 0, pNext: 8, pool: 16, count: 24, layouts: 32,
})
export const DESCRIPTOR_IMAGE_INFO = Object.freeze({ size: 24, sampler: 0, view: 8, layout: 16 })
export const WRITE_DESCRIPTOR_SET = Object.freeze({
  size: 64, sType: 0, pNext: 8, set: 16, binding: 24, arrayElement: 28, count: 32,
  type: 36, images: 40, buffers: 48, views: 56,
})
export const SAMPLER_CREATE = Object.freeze({
  size: 80, sType: 0, pNext: 8, flags: 16, magFilter: 20, minFilter: 24, mipmapMode: 28,
  addressU: 32, addressV: 36, addressW: 40, mipLodBias: 44, anisotropyEnable: 48,
  maxAnisotropy: 52, compareEnable: 56, compareOp: 60, minLod: 64, maxLod: 68,
  borderColor: 72, unnormalized: 76,
})
export const IMAGE_VIEW_CREATE = Object.freeze({
  size: 80, sType: 0, pNext: 8, flags: 16, image: 24, viewType: 32, format: 36,
  r: 40, g: 44, b: 48, a: 52, range: 56,
})
export const FRAMEBUFFER_CREATE = Object.freeze({
  size: 64, sType: 0, pNext: 8, flags: 16, renderPass: 24, count: 32,
  attachments: 40, width: 48, height: 52, layers: 56,
})

export const write_descriptor_set_layout_binding = (ptr, b) =>
  write(ptr, DESCRIPTOR_SET_LAYOUT_BINDING.size, [
    ['u32', DESCRIPTOR_SET_LAYOUT_BINDING.binding, b.binding],
    ['u32', DESCRIPTOR_SET_LAYOUT_BINDING.type, b.type],
    ['u32', DESCRIPTOR_SET_LAYOUT_BINDING.count, b.count ?? 1],
    ['u32', DESCRIPTOR_SET_LAYOUT_BINDING.stages, b.stages],
    ['ptr', DESCRIPTOR_SET_LAYOUT_BINDING.immutable, null],
  ])

export const write_descriptor_set_layout_bindings = (ptr, list) => {
  const size = DESCRIPTOR_SET_LAYOUT_BINDING.size
  const fields = []
  list.forEach((b, index) => {
    const base = index * size
    fields.push(
      ['u32', base + DESCRIPTOR_SET_LAYOUT_BINDING.binding, b.binding],
      ['u32', base + DESCRIPTOR_SET_LAYOUT_BINDING.type, b.type],
      ['u32', base + DESCRIPTOR_SET_LAYOUT_BINDING.count, b.count ?? 1],
      ['u32', base + DESCRIPTOR_SET_LAYOUT_BINDING.stages, b.stages],
      ['ptr', base + DESCRIPTOR_SET_LAYOUT_BINDING.immutable, null],
    )
  })
  return write(ptr, size * list.length, fields)
}

export const write_descriptor_set_layout_create = (ptr, info) =>
  write(ptr, DESCRIPTOR_SET_LAYOUT_CREATE.size, [
    ['u32', DESCRIPTOR_SET_LAYOUT_CREATE.sType, ST.descriptorSetLayoutCreate],
    ['ptr', DESCRIPTOR_SET_LAYOUT_CREATE.pNext, info.pNext],
    ['u32', DESCRIPTOR_SET_LAYOUT_CREATE.flags, 0],
    ['u32', DESCRIPTOR_SET_LAYOUT_CREATE.count, info.count],
    ['ptr', DESCRIPTOR_SET_LAYOUT_CREATE.bindings, info.bindings],
  ])

export const write_push_constant_range = (ptr, range) =>
  write(ptr, PUSH_CONSTANT_RANGE.size, [
    ['u32', PUSH_CONSTANT_RANGE.stages, range.stages],
    ['u32', PUSH_CONSTANT_RANGE.offset, range.offset ?? 0],
    ['u32', PUSH_CONSTANT_RANGE.bytes, range.size],
  ])

export const write_pipeline_layout_create = (ptr, info) =>
  write(ptr, PIPELINE_LAYOUT_CREATE.size, [
    ['u32', PIPELINE_LAYOUT_CREATE.sType, ST.pipelineLayoutCreate],
    ['ptr', PIPELINE_LAYOUT_CREATE.pNext, info.pNext],
    ['u32', PIPELINE_LAYOUT_CREATE.flags, 0],
    ['u32', PIPELINE_LAYOUT_CREATE.setCount, info.setCount],
    ['ptr', PIPELINE_LAYOUT_CREATE.sets, info.sets],
    ['u32', PIPELINE_LAYOUT_CREATE.rangeCount, info.rangeCount],
    ['ptr', PIPELINE_LAYOUT_CREATE.ranges, info.ranges],
  ])

export const write_descriptor_pool_size = (ptr, size) =>
  write(ptr, DESCRIPTOR_POOL_SIZE.size, [
    ['u32', DESCRIPTOR_POOL_SIZE.type, size.type],
    ['u32', DESCRIPTOR_POOL_SIZE.count, size.count],
  ])

export const write_descriptor_pool_create = (ptr, info) =>
  write(ptr, DESCRIPTOR_POOL_CREATE.size, [
    ['u32', DESCRIPTOR_POOL_CREATE.sType, ST.descriptorPoolCreate],
    ['ptr', DESCRIPTOR_POOL_CREATE.pNext, info.pNext],
    ['u32', DESCRIPTOR_POOL_CREATE.flags, 0],
    ['u32', DESCRIPTOR_POOL_CREATE.maxSets, info.maxSets],
    ['u32', DESCRIPTOR_POOL_CREATE.sizeCount, info.sizeCount],
    ['ptr', DESCRIPTOR_POOL_CREATE.sizes, info.sizes],
  ])

export const write_descriptor_set_allocate = (ptr, info) =>
  write(ptr, DESCRIPTOR_SET_ALLOCATE.size, [
    ['u32', DESCRIPTOR_SET_ALLOCATE.sType, ST.descriptorSetAllocate],
    ['ptr', DESCRIPTOR_SET_ALLOCATE.pNext, info.pNext],
    ['u64', DESCRIPTOR_SET_ALLOCATE.pool, info.pool],
    ['u32', DESCRIPTOR_SET_ALLOCATE.count, info.count],
    ['ptr', DESCRIPTOR_SET_ALLOCATE.layouts, info.layouts],
  ])

export const write_descriptor_image_info = (ptr, info) =>
  write(ptr, DESCRIPTOR_IMAGE_INFO.size, [
    ['u64', DESCRIPTOR_IMAGE_INFO.sampler, info.sampler],
    ['u64', DESCRIPTOR_IMAGE_INFO.view, info.view],
    ['u32', DESCRIPTOR_IMAGE_INFO.layout, info.layout],
  ])

export const write_write_descriptor_set = (ptr, info) =>
  write(ptr, WRITE_DESCRIPTOR_SET.size, [
    ['u32', WRITE_DESCRIPTOR_SET.sType, ST.writeDescriptorSet],
    ['ptr', WRITE_DESCRIPTOR_SET.pNext, info.pNext],
    ['u64', WRITE_DESCRIPTOR_SET.set, info.set],
    ['u32', WRITE_DESCRIPTOR_SET.binding, info.binding],
    ['u32', WRITE_DESCRIPTOR_SET.arrayElement, 0],
    ['u32', WRITE_DESCRIPTOR_SET.count, info.count ?? 1],
    ['u32', WRITE_DESCRIPTOR_SET.type, info.type],
    ['ptr', WRITE_DESCRIPTOR_SET.images, info.images],
    ['ptr', WRITE_DESCRIPTOR_SET.buffers, null],
    ['ptr', WRITE_DESCRIPTOR_SET.views, null],
  ])

export const write_write_descriptor_sets = (ptr, list) => {
  const size = WRITE_DESCRIPTOR_SET.size
  const fields = []
  list.forEach((info, index) => {
    const base = index * size
    fields.push(
      ['u32', base + WRITE_DESCRIPTOR_SET.sType, ST.writeDescriptorSet],
      ['ptr', base + WRITE_DESCRIPTOR_SET.pNext, null],
      ['u64', base + WRITE_DESCRIPTOR_SET.set, info.set],
      ['u32', base + WRITE_DESCRIPTOR_SET.binding, info.binding],
      ['u32', base + WRITE_DESCRIPTOR_SET.arrayElement, 0],
      ['u32', base + WRITE_DESCRIPTOR_SET.count, 1],
      ['u32', base + WRITE_DESCRIPTOR_SET.type, info.type],
      ['ptr', base + WRITE_DESCRIPTOR_SET.images, info.images],
      ['ptr', base + WRITE_DESCRIPTOR_SET.buffers, null],
      ['ptr', base + WRITE_DESCRIPTOR_SET.views, null],
    )
  })
  return write(ptr, size * list.length, fields)
}

export const write_sampler_create = (ptr, info) =>
  write(ptr, SAMPLER_CREATE.size, [
    ['u32', SAMPLER_CREATE.sType, ST.samplerCreate],
    ['ptr', SAMPLER_CREATE.pNext, info.pNext],
    ['u32', SAMPLER_CREATE.flags, 0],
    ['u32', SAMPLER_CREATE.magFilter, info.filter],
    ['u32', SAMPLER_CREATE.minFilter, info.filter],
    ['u32', SAMPLER_CREATE.mipmapMode, info.mipmapMode ?? 0],
    ['u32', SAMPLER_CREATE.addressU, info.addressMode],
    ['u32', SAMPLER_CREATE.addressV, info.addressMode],
    ['u32', SAMPLER_CREATE.addressW, info.addressMode],
    ['f32', SAMPLER_CREATE.mipLodBias, 0],
    ['u32', SAMPLER_CREATE.anisotropyEnable, 0],
    ['f32', SAMPLER_CREATE.maxAnisotropy, 1],
    ['u32', SAMPLER_CREATE.compareEnable, 0],
    ['u32', SAMPLER_CREATE.compareOp, 0],
    ['f32', SAMPLER_CREATE.minLod, 0],
    ['f32', SAMPLER_CREATE.maxLod, 0],
    ['u32', SAMPLER_CREATE.borderColor, info.borderColor ?? 0],
    ['u32', SAMPLER_CREATE.unnormalized, 0],
  ])

export const write_image_view_create = (ptr, info) =>
  write(ptr, IMAGE_VIEW_CREATE.size, [
    ['u32', IMAGE_VIEW_CREATE.sType, ST.imageViewCreate],
    ['ptr', IMAGE_VIEW_CREATE.pNext, info.pNext],
    ['u32', IMAGE_VIEW_CREATE.flags, 0],
    ['u64', IMAGE_VIEW_CREATE.image, info.image],
    ['u32', IMAGE_VIEW_CREATE.viewType, info.viewType],
    ['u32', IMAGE_VIEW_CREATE.format, info.format],
    ['u32', IMAGE_VIEW_CREATE.r, 0],
    ['u32', IMAGE_VIEW_CREATE.g, 0],
    ['u32', IMAGE_VIEW_CREATE.b, 0],
    ['u32', IMAGE_VIEW_CREATE.a, 0],
    ['u32', IMAGE_VIEW_CREATE.range, info.aspect],
    ['u32', IMAGE_VIEW_CREATE.range + 4, 0],
    ['u32', IMAGE_VIEW_CREATE.range + 8, 1],
    ['u32', IMAGE_VIEW_CREATE.range + 12, 0],
    ['u32', IMAGE_VIEW_CREATE.range + 16, 1],
  ])

export const write_framebuffer_create = (ptr, info) =>
  write(ptr, FRAMEBUFFER_CREATE.size, [
    ['u32', FRAMEBUFFER_CREATE.sType, ST.framebufferCreate],
    ['ptr', FRAMEBUFFER_CREATE.pNext, info.pNext],
    ['u32', FRAMEBUFFER_CREATE.flags, 0],
    ['u64', FRAMEBUFFER_CREATE.renderPass, info.renderPass],
    ['u32', FRAMEBUFFER_CREATE.count, info.count],
    ['ptr', FRAMEBUFFER_CREATE.attachments, info.attachments],
    ['u32', FRAMEBUFFER_CREATE.width, info.width],
    ['u32', FRAMEBUFFER_CREATE.height, info.height],
    ['u32', FRAMEBUFFER_CREATE.layers, 1],
  ])

