import { ST, write, write_layout } from '../vkbase.js'
export const DESCRIPTOR_SET_LAYOUT_BINDING = Object.freeze({
  size: 24,
  binding: 0,
  type: 4,
  count: 8,
  stages: 12,
  immutable: 16,
})
export const DESCRIPTOR_SET_LAYOUT_CREATE = Object.freeze({
  size: 32,
  sType: 0,
  pNext: 8,
  flags: 16,
  count: 20,
  bindings: 24,
})
export const PUSH_CONSTANT_RANGE = Object.freeze({ size: 12, stages: 0, offset: 4, bytes: 8 })
export const PIPELINE_LAYOUT_CREATE = Object.freeze({
  size: 48,
  sType: 0,
  pNext: 8,
  flags: 16,
  setCount: 20,
  sets: 24,
  rangeCount: 32,
  ranges: 40,
})
export const DESCRIPTOR_POOL_SIZE = Object.freeze({ size: 8, type: 0, count: 4 })
export const DESCRIPTOR_POOL_CREATE = Object.freeze({
  size: 40,
  sType: 0,
  pNext: 8,
  flags: 16,
  maxSets: 20,
  sizeCount: 24,
  sizes: 32,
})
export const DESCRIPTOR_SET_ALLOCATE = Object.freeze({ size: 40, sType: 0, pNext: 8, pool: 16, count: 24, layouts: 32 })
export const DESCRIPTOR_IMAGE_INFO = Object.freeze({ size: 24, sampler: 0, view: 8, layout: 16 })
export const WRITE_DESCRIPTOR_SET = Object.freeze({
  size: 64,
  sType: 0,
  pNext: 8,
  set: 16,
  binding: 24,
  arrayElement: 28,
  count: 32,
  type: 36,
  images: 40,
  buffers: 48,
  views: 56,
})
export const SAMPLER_CREATE = Object.freeze({
  size: 80,
  sType: 0,
  pNext: 8,
  flags: 16,
  magFilter: 20,
  minFilter: 24,
  mipmapMode: 28,
  addressU: 32,
  addressV: 36,
  addressW: 40,
  mipLodBias: 44,
  anisotropyEnable: 48,
  maxAnisotropy: 52,
  compareEnable: 56,
  compareOp: 60,
  minLod: 64,
  maxLod: 68,
  borderColor: 72,
  unnormalized: 76,
})
export const IMAGE_VIEW_CREATE = Object.freeze({
  size: 80,
  sType: 0,
  pNext: 8,
  flags: 16,
  image: 24,
  viewType: 32,
  format: 36,
  r: 40,
  g: 44,
  b: 48,
  a: 52,
  range: 56,
})
export const FRAMEBUFFER_CREATE = Object.freeze({
  size: 64,
  sType: 0,
  pNext: 8,
  flags: 16,
  renderPass: 24,
  count: 32,
  attachments: 40,
  width: 48,
  height: 52,
  layers: 56,
})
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
  write_layout(ptr, DESCRIPTOR_SET_LAYOUT_CREATE, [
    ['u32', 'sType', ST.descriptorSetLayoutCreate],
    ['ptr', 'pNext', info.pNext],
    ['u32', 'flags', 0],
    ['u32', 'count', info.count],
    ['ptr', 'bindings', info.bindings],
  ])
export const write_push_constant_range = (ptr, range) =>
  write_layout(ptr, PUSH_CONSTANT_RANGE, [
    ['u32', 'stages', range.stages],
    ['u32', 'offset', range.offset ?? 0],
    ['u32', 'bytes', range.size],
  ])
export const write_pipeline_layout_create = (ptr, info) =>
  write_layout(ptr, PIPELINE_LAYOUT_CREATE, [
    ['u32', 'sType', ST.pipelineLayoutCreate],
    ['ptr', 'pNext', info.pNext],
    ['u32', 'flags', 0],
    ['u32', 'setCount', info.setCount],
    ['ptr', 'sets', info.sets],
    ['u32', 'rangeCount', info.rangeCount],
    ['ptr', 'ranges', info.ranges],
  ])
export const write_descriptor_pool_size = (ptr, size) =>
  write_layout(ptr, DESCRIPTOR_POOL_SIZE, [
    ['u32', 'type', size.type],
    ['u32', 'count', size.count],
  ])
export const write_descriptor_pool_create = (ptr, info) =>
  write_layout(ptr, DESCRIPTOR_POOL_CREATE, [
    ['u32', 'sType', ST.descriptorPoolCreate],
    ['ptr', 'pNext', info.pNext],
    ['u32', 'flags', 0],
    ['u32', 'maxSets', info.maxSets],
    ['u32', 'sizeCount', info.sizeCount],
    ['ptr', 'sizes', info.sizes],
  ])
export const write_descriptor_set_allocate = (ptr, info) =>
  write_layout(ptr, DESCRIPTOR_SET_ALLOCATE, [
    ['u32', 'sType', ST.descriptorSetAllocate],
    ['ptr', 'pNext', info.pNext],
    ['u64', 'pool', info.pool],
    ['u32', 'count', info.count],
    ['ptr', 'layouts', info.layouts],
  ])
export const write_descriptor_image_info = (ptr, info) =>
  write_layout(ptr, DESCRIPTOR_IMAGE_INFO, [
    ['u64', 'sampler', info.sampler],
    ['u64', 'view', info.view],
    ['u32', 'layout', info.layout],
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
  write_layout(ptr, SAMPLER_CREATE, [
    ['u32', 'sType', ST.samplerCreate],
    ['ptr', 'pNext', info.pNext],
    ['u32', 'flags', 0],
    ['u32', 'magFilter', info.filter],
    ['u32', 'minFilter', info.filter],
    ['u32', 'mipmapMode', info.mipmapMode ?? 0],
    ['u32', 'addressU', info.addressMode],
    ['u32', 'addressV', info.addressMode],
    ['u32', 'addressW', info.addressMode],
    ['f32', 'mipLodBias', 0],
    ['u32', 'anisotropyEnable', 0],
    ['f32', 'maxAnisotropy', 1],
    ['u32', 'compareEnable', 0],
    ['u32', 'compareOp', 0],
    ['f32', 'minLod', 0],
    ['f32', 'maxLod', 0],
    ['u32', 'borderColor', info.borderColor ?? 0],
    ['u32', 'unnormalized', 0],
  ])
export const write_image_view_create = (ptr, info) =>
  write_layout(ptr, IMAGE_VIEW_CREATE, [
    ['u32', 'sType', ST.imageViewCreate],
    ['ptr', 'pNext', info.pNext],
    ['u32', 'flags', 0],
    ['u64', 'image', info.image],
    ['u32', 'viewType', info.viewType],
    ['u32', 'format', info.format],
    ['u32', 'r', 0],
    ['u32', 'g', 0],
    ['u32', 'b', 0],
    ['u32', 'a', 0],
    ['u32', 'range', info.aspect],
    ['u32', IMAGE_VIEW_CREATE.range + 4, 0],
    ['u32', IMAGE_VIEW_CREATE.range + 8, 1],
    ['u32', IMAGE_VIEW_CREATE.range + 12, 0],
    ['u32', IMAGE_VIEW_CREATE.range + 16, 1],
  ])
export const write_framebuffer_create = (ptr, info) =>
  write_layout(ptr, FRAMEBUFFER_CREATE, [
    ['u32', 'sType', ST.framebufferCreate],
    ['ptr', 'pNext', info.pNext],
    ['u32', 'flags', 0],
    ['u64', 'renderPass', info.renderPass],
    ['u32', 'count', info.count],
    ['ptr', 'attachments', info.attachments],
    ['u32', 'width', info.width],
    ['u32', 'height', info.height],
    ['u32', 'layers', 1],
  ])
