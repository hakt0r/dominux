// transfer — buffer creation and image/buffer copy records.

import { write } from '../vkbase.js'
import { ST } from '../vkbase.js'

export const BUFFER_CREATE = Object.freeze({
  size: 56, sType: 0, pNext: 8, flags: 16, bytes: 24, usage: 32,
  sharing: 36, familyCount: 40, families: 48,
})
export const BUFFER_IMAGE_COPY = Object.freeze({
  size: 56, offset: 0, rowLength: 8, imageHeight: 12, subresource: 16,
  imageOffset: 32, imageExtent: 44,
})

export const IMAGE_COPY = Object.freeze({
  size: 68, srcSubresource: 0, srcOffset: 16, dstSubresource: 28, dstOffset: 44, extent: 56,
})

export const write_image_copy = (ptr, info) =>
  write(ptr, IMAGE_COPY.size, [
    ['u32', IMAGE_COPY.srcSubresource, 1],
    ['u32', IMAGE_COPY.srcSubresource + 4, 0],
    ['u32', IMAGE_COPY.srcSubresource + 8, 0],
    ['u32', IMAGE_COPY.srcSubresource + 12, 1],
    ['i32', IMAGE_COPY.srcOffset, info.srcX ?? 0],
    ['i32', IMAGE_COPY.srcOffset + 4, info.srcY ?? 0],
    ['i32', IMAGE_COPY.srcOffset + 8, 0],
    ['u32', IMAGE_COPY.dstSubresource, 1],
    ['u32', IMAGE_COPY.dstSubresource + 4, 0],
    ['u32', IMAGE_COPY.dstSubresource + 8, 0],
    ['u32', IMAGE_COPY.dstSubresource + 12, 1],
    ['i32', IMAGE_COPY.dstOffset, info.dstX ?? 0],
    ['i32', IMAGE_COPY.dstOffset + 4, info.dstY ?? 0],
    ['i32', IMAGE_COPY.dstOffset + 8, 0],
    ['u32', IMAGE_COPY.extent, info.width],
    ['u32', IMAGE_COPY.extent + 4, info.height],
    ['u32', IMAGE_COPY.extent + 8, 1],
  ])

export const write_buffer_create = (ptr, info) =>
  write(ptr, BUFFER_CREATE.size, [
    ['u32', BUFFER_CREATE.sType, ST.bufferCreate],
    ['ptr', BUFFER_CREATE.pNext, info.pNext],
    ['u32', BUFFER_CREATE.flags, 0],
    ['u64', BUFFER_CREATE.bytes, info.size],
    ['u32', BUFFER_CREATE.usage, info.usage],
    ['u32', BUFFER_CREATE.sharing, 0],
    ['u32', BUFFER_CREATE.familyCount, 0],
    ['ptr', BUFFER_CREATE.families, null],
  ])

export const write_buffer_image_copy = (ptr, info) =>
  write(ptr, BUFFER_IMAGE_COPY.size, [
    ['u64', BUFFER_IMAGE_COPY.offset, info.offset ?? 0],
    ['u32', BUFFER_IMAGE_COPY.rowLength, info.rowLength ?? 0],
    ['u32', BUFFER_IMAGE_COPY.imageHeight, info.imageHeight ?? 0],
    ['u32', BUFFER_IMAGE_COPY.subresource, info.aspect ?? 1],
    ['u32', BUFFER_IMAGE_COPY.subresource + 4, 0],
    ['u32', BUFFER_IMAGE_COPY.subresource + 8, 0],
    ['u32', BUFFER_IMAGE_COPY.subresource + 12, 1],
    ['i32', BUFFER_IMAGE_COPY.imageOffset, info.x ?? 0],
    ['i32', BUFFER_IMAGE_COPY.imageOffset + 4, info.y ?? 0],
    ['i32', BUFFER_IMAGE_COPY.imageOffset + 8, 0],
    ['u32', BUFFER_IMAGE_COPY.imageExtent, info.width],
    ['u32', BUFFER_IMAGE_COPY.imageExtent + 4, info.height],
    ['u32', BUFFER_IMAGE_COPY.imageExtent + 8, 1],
  ])
