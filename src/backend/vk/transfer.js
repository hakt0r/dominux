import { ST, write_layout } from '../vkbase.js'
export const BUFFER_CREATE = Object.freeze({
  size: 56,
  sType: 0,
  pNext: 8,
  flags: 16,
  bytes: 24,
  usage: 32,
  sharing: 36,
  familyCount: 40,
  families: 48,
})
export const BUFFER_IMAGE_COPY = Object.freeze({
  size: 56,
  offset: 0,
  rowLength: 8,
  imageHeight: 12,
  subresource: 16,
  imageOffset: 32,
  imageExtent: 44,
})
export const IMAGE_COPY = Object.freeze({
  size: 68,
  srcSubresource: 0,
  srcOffset: 16,
  dstSubresource: 28,
  dstOffset: 44,
  extent: 56,
})
export const write_image_copy = (ptr, info) =>
  write_layout(ptr, IMAGE_COPY, [
    ['u32', 'srcSubresource', 1],
    ['u32', IMAGE_COPY.srcSubresource + 4, 0],
    ['u32', IMAGE_COPY.srcSubresource + 8, 0],
    ['u32', IMAGE_COPY.srcSubresource + 12, 1],
    ['i32', 'srcOffset', info.srcX ?? 0],
    ['i32', IMAGE_COPY.srcOffset + 4, info.srcY ?? 0],
    ['i32', IMAGE_COPY.srcOffset + 8, 0],
    ['u32', 'dstSubresource', 1],
    ['u32', IMAGE_COPY.dstSubresource + 4, 0],
    ['u32', IMAGE_COPY.dstSubresource + 8, 0],
    ['u32', IMAGE_COPY.dstSubresource + 12, 1],
    ['i32', 'dstOffset', info.dstX ?? 0],
    ['i32', IMAGE_COPY.dstOffset + 4, info.dstY ?? 0],
    ['i32', IMAGE_COPY.dstOffset + 8, 0],
    ['u32', 'extent', info.width],
    ['u32', IMAGE_COPY.extent + 4, info.height],
    ['u32', IMAGE_COPY.extent + 8, 1],
  ])
export const write_buffer_create = (ptr, info) =>
  write_layout(ptr, BUFFER_CREATE, [
    ['u32', 'sType', ST.bufferCreate],
    ['ptr', 'pNext', info.pNext],
    ['u32', 'flags', 0],
    ['u64', 'bytes', info.size],
    ['u32', 'usage', info.usage],
    ['u32', 'sharing', 0],
    ['u32', 'familyCount', 0],
    ['ptr', 'families', null],
  ])
export const write_buffer_image_copy = (ptr, info) =>
  write_layout(ptr, BUFFER_IMAGE_COPY, [
    ['u64', 'offset', info.offset ?? 0],
    ['u32', 'rowLength', info.rowLength ?? 0],
    ['u32', 'imageHeight', info.imageHeight ?? 0],
    ['u32', 'subresource', info.aspect ?? 1],
    ['u32', BUFFER_IMAGE_COPY.subresource + 4, 0],
    ['u32', BUFFER_IMAGE_COPY.subresource + 8, 0],
    ['u32', BUFFER_IMAGE_COPY.subresource + 12, 1],
    ['i32', 'imageOffset', info.x ?? 0],
    ['i32', BUFFER_IMAGE_COPY.imageOffset + 4, info.y ?? 0],
    ['i32', BUFFER_IMAGE_COPY.imageOffset + 8, 0],
    ['u32', 'imageExtent', info.width],
    ['u32', BUFFER_IMAGE_COPY.imageExtent + 4, info.height],
    ['u32', BUFFER_IMAGE_COPY.imageExtent + 8, 1],
  ])
