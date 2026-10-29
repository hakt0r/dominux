// vkbase — staging helpers for Vulkan structs.

import { isPointer } from 'rt:ffi'
import { load_shim, read_bytes, write_bytes } from './shim.js'
import { poke_fields } from './structs_base.js'

const decoder = new TextDecoder()

export const ST = Object.freeze({
  applicationInfo: 0,
  instanceCreate: 1,
  deviceQueueCreate: 2,
  deviceCreate: 3,
  submitInfo: 4,
  memoryAllocate: 5,
  fenceCreate: 8,
  bufferCreate: 12,
  imageCreate: 14,
  imageViewCreate: 15,
  shaderModuleCreate: 16,
  pipelineShaderStageCreate: 18,
  pipelineVertexInputStateCreate: 19,
  pipelineInputAssemblyStateCreate: 20,
  pipelineViewportStateCreate: 22,
  pipelineRasterizationStateCreate: 23,
  pipelineMultisampleStateCreate: 24,
  pipelineColorBlendStateCreate: 26,
  pipelineDynamicStateCreate: 27,
  graphicsPipelineCreate: 28,
  pipelineLayoutCreate: 30,
  samplerCreate: 31,
  descriptorSetLayoutCreate: 32,
  descriptorPoolCreate: 33,
  descriptorSetAllocate: 34,
  writeDescriptorSet: 35,
  framebufferCreate: 37,
  renderPassCreate: 38,
  commandPoolCreate: 39,
  commandBufferAllocate: 40,
  commandBufferBegin: 42,
  renderPassBegin: 43,
  imageMemoryBarrier: 45,
  externalMemoryImageCreate: 1000072001,
  exportMemoryAllocate: 1000072002,
  importMemoryFd: 1000074000,
  memoryFdProperties: 1000074001,
  memoryGetFd: 1000074002,
  drmModifierExplicit: 1000158004,
})

export const put = (view, type, offset, value) => {
  if (type === 'u32') view.setUint32(offset, value ?? 0, true)
  if (type === 'i32') view.setInt32(offset, value ?? 0, true)
  if (type === 'f32') view.setFloat32(offset, value ?? 0, true)
  if (type === 'u64') view.setBigUint64(offset, BigInt(value ?? 0), true)
  if (type === 'ptr') view.setBigUint64(offset, isPointer(value) ? 0n : BigInt(value ?? 0), true)
}

export const write = async (ptr, size, fields) => {
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)
  for (const [type, offset, value] of fields) put(view, type, offset, value)
  await write_bytes(ptr, bytes)
  const pointers = fields.filter(([type]) => type === 'ptr').map(([, offset, value]) => [offset, value])
  await poke_fields(await load_shim(), ptr, pointers)
  return ptr
}

export const read = async (ptr, size) => {
  const bytes = await read_bytes(ptr, size)
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

export const text_at = (view, offset, length) => {
  const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, length)
  const end = bytes.indexOf(0)
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
}
