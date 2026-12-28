import { isPointer, pointerHandle } from 'rt:ffi'
import { load_shim, write_bytes } from './shim.js'
import { poke_fields, put, read_at, text_at, view_of } from './structs_base.js'
export { put }
export const read = (ptr, size) => view_of(ptr, size)
export { text_at }
// Vulkan create-info structs are little-endian; stype values are the core/extension numbers below.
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
export const write = async (ptr, size, fields) => {
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer), pointers = []
  for (const [type, offset, value] of fields) {
    if (type !== 'ptr') put(view, type, offset, value)
    else if (isPointer(value) && pointerHandle(value) !== 0) pointers.push([offset, value])
    else view.setBigUint64(offset, isPointer(value) ? 0n : BigInt(value ?? 0), true)
  }
  await write_bytes(ptr, bytes)
  if (pointers.length > 0) await poke_fields(await load_shim(), ptr, pointers)
  return ptr
}
export const write_layout = async (ptr, layout, rows) => {
  const fields = rows.map(([type, field, value]) => [type, layout[field] ?? field, value])
  return write(ptr, layout.size, fields)
}
export { read_at }
