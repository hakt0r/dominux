import { NULL } from '../shim.js'
import { check, entry, read_u64 } from './abi.js'
import { create_objects } from './pipeline.js'
import { create_image, free_image, settle_images } from './images.js'
import { free_buffer } from './buffer.js'
import { flush_renderer, readback_image, settle } from './submit.js'
import { create_shader_module } from './spv.js'
import * as SPIRV from './spirv.js'
import * as V from '../vkstructs.js'
import { DESCRIPTOR_IMAGE_INFO, DESCRIPTOR_SET_ALLOCATE, WRITE_DESCRIPTOR_SET } from './structs.js'
import { BUFFER_IMAGE_COPY, IMAGE_COPY } from './transfer.js'
import { RECT2D, VIEWPORT } from './viewport.js'
import { RENDER_PASS_BEGIN } from './pass.js'
import { PUSH_CONSTANT_SIZE } from './consts.js'
const SCRATCH = Object.freeze({
  barrier: () => V.IMAGE_MEMORY_BARRIER.size,
  viewport: () => VIEWPORT.size,
  scissor: () => RECT2D.size,
  region: () => BUFFER_IMAGE_COPY.size,
  push: () => PUSH_CONSTANT_SIZE,
  imageCopy: () => IMAGE_COPY.size,
  allocInfo: () => DESCRIPTOR_SET_ALLOCATE.size,
  texInfo: () => DESCRIPTOR_IMAGE_INFO.size,
  maskInfo: () => DESCRIPTOR_IMAGE_INFO.size,
  writes: () => WRITE_DESCRIPTOR_SET.size * 2,
  handles: () => 16,
  offsets: () => 16,
  mappedRange: () => 40,
  out: () => 8,
  passBegin: () => RENDER_PASS_BEGIN.size,
  begin: () => V.COMMAND_BUFFER_BEGIN.size,
  submit: () => V.SUBMIT_INFO.size,
  commandBuffers: () => 16,
  fences: () => 16,
})
const create_commands = async (renderer) => {
  const ctx = renderer.ctx
  const shim = renderer.shim, poolInfo = await shim.alloc(V.COMMAND_POOL_CREATE.size)
  await V.write_command_pool_create(poolInfo, ctx.queueFamily)
  const createPool = await entry(ctx, 'vkCreateCommandPool', 'i32(i64, ptr, ptr, ptr)'), poolOut = await shim.alloc(8)
  check(await createPool(ctx.device, poolInfo, NULL, poolOut), 'vkCreateCommandPool')
  const pool = await read_u64(poolOut), bufferInfo = await shim.alloc(V.COMMAND_BUFFER_ALLOCATE.size)
  await V.write_command_buffer_allocate(bufferInfo, pool)
  const allocate = await entry(ctx, 'vkAllocateCommandBuffers', 'i32(i64, ptr, ptr)'), bufferOut = await shim.alloc(8)
  check(await allocate(ctx.device, bufferInfo, bufferOut), 'vkAllocateCommandBuffers')
  const buffer = await read_u64(bufferOut), fenceInfo = await shim.alloc(V.FENCE_CREATE.size)
  await V.write_fence_create(fenceInfo)
  const createFence = await entry(ctx, 'vkCreateFence', 'i32(i64, ptr, ptr, ptr)'), fenceOut = await shim.alloc(8)
  check(await createFence(ctx.device, fenceInfo, NULL, fenceOut), 'vkCreateFence')
  const fence = await read_u64(fenceOut)
  return { pool, buffer, fence }
}
const create_scratch = async (shim) => {
  const scratch = {}
  const owned = []
  for (const [name, size] of Object.entries(SCRATCH)) {
    scratch[name] = await shim.alloc(size())
    owned.push(scratch[name])
  }
  await shim.write_bytes(scratch.offsets, new Uint8Array(16))
  return { scratch, owned }
}
export const create_renderer = async (ctx) => {
  const shim = ctx.shim
  const renderer = {
    ctx,
    shim,
    ops: [],
    views: new Map(),
    framebuffers: new Map(),
    images: new Set(),
    scratchCopies: new Map(),
    pendingImages: new Set(),
    pendingFrees: new Set(),
    destroyed: false,
    pending: false,
    pendingBuffers: [],
    serial: Promise.resolve(),
  }
  const allocated = await create_scratch(shim)
  renderer.scratch = allocated.scratch
  renderer.scratchList = allocated.owned
  const commands = await create_commands(renderer)
  renderer.commandPool = commands.pool
  renderer.commandBuffer = commands.buffer
  renderer.fence = commands.fence
  const modules = {
    composeVert: await create_shader_module(ctx, shim, SPIRV.COMPOSE_VERT),
    composeFrag: await create_shader_module(ctx, shim, SPIRV.COMPOSE_FRAG),
    triVert: await create_shader_module(ctx, shim, SPIRV.TRI_VERT),
    triFrag: await create_shader_module(ctx, shim, SPIRV.TRI_FRAG),
  }
  await create_objects(renderer, modules)
  renderer.fn = {
    bindPipeline: await entry(ctx, 'vkCmdBindPipeline', 'void(i64, i32, i64)'),
    bindSet: await entry(ctx, 'vkCmdBindDescriptorSets', 'void(i64, i32, i64, i32, i32, ptr, i32, ptr)'),
    pushConstants: await entry(ctx, 'vkCmdPushConstants', 'void(i64, i64, i32, i32, i32, ptr)'),
    draw: await entry(ctx, 'vkCmdDraw', 'void(i64, i32, i32, i32, i32)'),
    scissor: await entry(ctx, 'vkCmdSetScissor', 'void(i64, i32, i32, ptr)'),
  }
  const white = create_image(renderer, 1, 1)
  if (white instanceof Error) throw white
  renderer.white = white
  renderer.ops.push({
    kind: 'upload',
    image: white,
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    stride: 4,
    bytes: new Uint8Array([255, 255, 255, 255]),
  })
  attach_api(renderer)
  return renderer
}
const attach_api = (renderer) => {
  renderer.image = (width, height, format) => create_image(renderer, width, height, format)
  renderer.view = (image) => image.view ?? null
  renderer.framebuffer = (image) => image.framebuffer ?? null
  renderer.queue = (op) => {
    renderer.ops.push(op)
  }
  renderer.upload = async (image, area) => {
    renderer.ops.push({
      kind: 'upload',
      image,
      x: area.x,
      y: area.y,
      width: area.width,
      height: area.height,
      stride: area.stride,
      bytes: area.bytes,
    })
  }
  renderer.transfer = (source, target, rects) => {
    renderer.ops.push({ kind: 'transfer', source, target, rects: rects ?? null })
  }
  renderer.flush = (options) => exclusive(renderer, () => flush_renderer(renderer, options))
  renderer.readback = (image, area) => exclusive(renderer, () => readback_image(renderer, image, area))
  renderer.free_image = (image) => {
    if (image != null) renderer.pendingFrees.add(image)
  }
  renderer.destroy = () => exclusive(renderer, () => destroy_renderer(renderer))
}
const exclusive = (renderer, task) => {
  const run = renderer.serial.then(task, task)
  renderer.serial = run.then(() => undefined, () => undefined)
  return run
}
const destroy_all = async (ctx, name, signature, handles) => {
  const callable = await ctx.loader.resolve(ctx.instance, name, signature)
  if (callable === null) return
  for (const handle of handles) await callable(ctx.device, handle, NULL)
}
const destroy_scratch = async (renderer, image) => {
  const ctx = renderer.ctx
  if (image.view != null) {
    const destroyView = await ctx.loader.resolve(ctx.instance, 'vkDestroyImageView', 'void(i64, i64, ptr)')
    if (destroyView !== null) await destroyView(ctx.device, image.view, NULL)
    renderer.views.delete(image.handle)
  }
  if (typeof image.destroy === 'function') await image.destroy(ctx.device, image.handle, NULL)
  const free = await ctx.loader.resolve(ctx.instance, 'vkFreeMemory', 'void(i64, i64, ptr)')
  if (free !== null && image.memory != null) await free(ctx.device, image.memory, NULL)
}
const destroy_renderer = async (renderer) => {
  if (renderer.destroyed) return
  renderer.destroyed = true
  const ctx = renderer.ctx
  await settle(renderer)
  const idle = await entry(ctx, 'vkDeviceWaitIdle', 'i32(i64)')
  check(await idle(ctx.device), 'vkDeviceWaitIdle')
  await settle_images(renderer)
  if (renderer.readbackStaging != null) {
    await free_buffer(renderer, renderer.readbackStaging)
    renderer.readbackStaging = null
  }
  if (renderer.uploadStaging != null) {
    await free_buffer(renderer, renderer.uploadStaging)
    renderer.uploadStaging = null
  }
  renderer.pendingFrees.clear()
  for (const image of [...renderer.images]) await free_image(renderer, image)
  renderer.images.clear()
  for (const image of renderer.scratchCopies.values()) await destroy_scratch(renderer, image)
  renderer.scratchCopies.clear()
  await destroy_all(ctx, 'vkDestroyPipeline', 'void(i64, i64, ptr)', [
    ...renderer.pipelines.values(),
    ...renderer.trianglePipelines.values(),
  ])
  await destroy_all(ctx, 'vkDestroyShaderModule', 'void(i64, i64, ptr)', Object.values(renderer.modules))
  await destroy_all(ctx, 'vkDestroySampler', 'void(i64, i64, ptr)', Object.values(renderer.samplers))
  await destroy_all(ctx, 'vkDestroyDescriptorPool', 'void(i64, i64, ptr)', [renderer.descriptorPool])
  await destroy_all(ctx, 'vkDestroyPipelineLayout', 'void(i64, i64, ptr)', [renderer.pipelineLayout])
  await destroy_all(ctx, 'vkDestroyDescriptorSetLayout', 'void(i64, i64, ptr)', [renderer.setLayout])
  await destroy_all(ctx, 'vkDestroyRenderPass', 'void(i64, i64, ptr)', [renderer.renderPass])
  await destroy_all(ctx, 'vkDestroyImageView', 'void(i64, i64, ptr)', [...renderer.views.values()])
  await destroy_all(ctx, 'vkDestroyFramebuffer', 'void(i64, i64, ptr)', [...renderer.framebuffers.values()])
  await destroy_all(ctx, 'vkDestroyFence', 'void(i64, i64, ptr)', [renderer.fence])
  await destroy_all(ctx, 'vkDestroyCommandPool', 'void(i64, i64, ptr)', [renderer.commandPool])
  renderer.views.clear()
  renderer.framebuffers.clear()
}
