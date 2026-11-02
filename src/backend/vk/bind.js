// bind — descriptor sets, push constants and dynamic viewport/scissor state.

import { NULL } from '../shim.js'
import {
  write_descriptor_set_allocate,
  write_descriptor_image_info,
  write_write_descriptor_sets,
} from './structs.js'
import { write_viewport, write_rect2d } from './viewport.js'
import { entry, check, read_u64, u64_array } from './abi.js'
import {
  STAGE_VERTEX_FRAGMENT,
  PUSH_CONSTANT_SIZE,
  DESCRIPTOR_COMBINED_IMAGE_SAMPLER,
} from './consts.js'

export const set_viewport = async (renderer, cmd, target) => {
  await write_viewport(renderer.scratch.viewport, { x: 0, y: 0, width: target.width, height: target.height })
  const viewport = await entry(renderer.ctx, 'vkCmdSetViewport', 'void(i64, i32, i32, ptr)')
  await viewport(cmd, 0, 1, renderer.scratch.viewport)
}

const clipped = (box, width, height) => {
  const left = Math.max(0, Math.trunc(box.x))
  const top = Math.max(0, Math.trunc(box.y))
  const right = Math.min(width, Math.trunc(box.x + box.width))
  const bottom = Math.min(height, Math.trunc(box.y + box.height))
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

export const set_scissor = async (renderer, cmd, target, clip) => {
  const box = clip ?? { x: 0, y: 0, width: target.width, height: target.height }
  const { x, y, width, height } = clipped(box, target.width, target.height)
  const previous = renderer.lastScissor
  if (previous === undefined || previous.x !== x || previous.y !== y ||
      previous.width !== width || previous.height !== height) {
    await write_rect2d(renderer.scratch.scissor, { x, y, width, height })
    await renderer.fn.scissor(cmd, 0, 1, renderer.scratch.scissor)
    renderer.lastScissor = { x, y, width, height }
  }
  return width > 0 && height > 0
}

const push_scratch = (renderer) => {
  const scratch = renderer.scratch
  if (scratch.pushBytes === undefined) {
    scratch.pushBytes = new Uint8Array(PUSH_CONSTANT_SIZE)
    scratch.pushView = new DataView(scratch.pushBytes.buffer)
  }
  return scratch
}

export const push_constants = async (renderer, cmd, values) => {
  const scratch = push_scratch(renderer)
  const bytes = scratch.pushBytes
  const view = scratch.pushView
  const floats = [...values.dst, ...values.src, ...values.color, ...values.target]
  floats.forEach((value, index) => view.setFloat32(index * 4, value, true))
  const srcSize = values.srcSize ?? [1, 1]
  view.setFloat32(64, srcSize[0], true)
  view.setFloat32(68, srcSize[1], true)
  view.setUint32(72, values.mode ?? 0, true)
  view.setUint32(76, values.linear ?? 0, true)
  const maskSrc = values.maskSrc ?? [0, 0, 1, 1]
  maskSrc.forEach((value, index) => view.setFloat32(80 + index * 4, value, true))
  const maskSize = values.maskSize ?? [1, 1]
  view.setFloat32(96, maskSize[0], true)
  view.setFloat32(100, maskSize[1], true)
  await renderer.shim.write_bytes(scratch.push, bytes)
  await renderer.fn.pushConstants(cmd, renderer.pipelineLayout, STAGE_VERTEX_FRAGMENT, 0, PUSH_CONSTANT_SIZE, scratch.push)
}

export const allocate_set = async (renderer, texture, mask, filter) => {
  const key = `${texture.view}:${texture.layout}:${mask.view}:${mask.layout}:${filter}`
  const cached = renderer.setCache.get(key)
  if (cached !== undefined) return cached
  const ctx = renderer.ctx
  const shim = renderer.shim
  await write_descriptor_set_allocate(renderer.scratch.allocInfo, {
    pool: renderer.descriptorPool, count: 1, layouts: await u64_array(shim, [renderer.setLayout]),
  })
  const allocate = await entry(ctx, 'vkAllocateDescriptorSets', 'i32(i64, ptr, ptr)')
  check(await allocate(ctx.device, renderer.scratch.allocInfo, renderer.scratch.out), 'vkAllocateDescriptorSets')
  const set = await read_u64(renderer.scratch.out)
  const sampler = filter === 'linear' ? renderer.samplers.linear : renderer.samplers.nearest
  await write_descriptor_image_info(renderer.scratch.texInfo, {
    sampler, view: texture.view, layout: texture.layout,
  })
  await write_descriptor_image_info(renderer.scratch.maskInfo, {
    sampler, view: mask.view, layout: mask.layout,
  })
  await write_write_descriptor_sets(renderer.scratch.writes, [
    { set, binding: 0, type: DESCRIPTOR_COMBINED_IMAGE_SAMPLER, images: renderer.scratch.texInfo },
    { set, binding: 1, type: DESCRIPTOR_COMBINED_IMAGE_SAMPLER, images: renderer.scratch.maskInfo },
  ])
  const update = await entry(ctx, 'vkUpdateDescriptorSets', 'void(i64, i32, ptr, i32, ptr)')
  await update(ctx.device, 2, renderer.scratch.writes, 0, NULL)
  renderer.setCache.set(key, set)
  return set
}

export const bind_set = async (renderer, cmd, set) => {
  if (renderer.boundSet === set) return
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, set, true)
  await renderer.shim.write_bytes(renderer.scratch.handles, bytes)
  await renderer.fn.bindSet(cmd, 0, renderer.pipelineLayout, 0, 1, renderer.scratch.handles, 0, NULL)
  renderer.boundSet = set
}
