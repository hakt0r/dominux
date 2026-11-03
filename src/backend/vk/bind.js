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

const DEFAULT_SRC_SIZE = Object.freeze([1, 1])
const DEFAULT_MASK_SRC = Object.freeze([0, 0, 1, 1])

export const set_viewport = async (renderer, cmd, target) => {
  await write_viewport(renderer.scratch.viewport, { x: 0, y: 0, width: target.width, height: target.height })
  const viewport = await entry(renderer.ctx, 'vkCmdSetViewport', 'void(i64, i32, i32, ptr)')
  await viewport(cmd, 0, 1, renderer.scratch.viewport)
}

const scissor_scratch = (renderer) => {
  if (renderer.scissorState !== undefined) return renderer.scissorState
  renderer.scissorState = { x: 0, y: 0, width: 0, height: 0 }
  return renderer.scissorState
}

// The dynamic scissor changes once per clipped draw. A box object and a fresh
// last-value object per change is pure garbage, so both live on the renderer;
// begin() clears lastScissor and the scratch is rewritten in place.
export const set_scissor = async (renderer, cmd, target, clip) => {
  const x = clip?.x ?? 0
  const y = clip?.y ?? 0
  const box_width = clip?.width ?? target.width
  const box_height = clip?.height ?? target.height
  const left = Math.max(0, Math.trunc(x))
  const top = Math.max(0, Math.trunc(y))
  const right = Math.min(target.width, Math.trunc(x + box_width))
  const bottom = Math.min(target.height, Math.trunc(y + box_height))
  const width = Math.max(0, right - left)
  const height = Math.max(0, bottom - top)
  const scratch = scissor_scratch(renderer)
  if (renderer.lastScissor !== scratch || scratch.x !== left || scratch.y !== top ||
      scratch.width !== width || scratch.height !== height) {
    scratch.x = left
    scratch.y = top
    scratch.width = width
    scratch.height = height
    await write_rect2d(renderer.scratch.scissor, scratch)
    await renderer.fn.scissor(cmd, 0, 1, renderer.scratch.scissor)
    renderer.lastScissor = scratch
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

const put4 = (view, offset, values) => {
  view.setFloat32(offset, values[0], true)
  view.setFloat32(offset + 4, values[1], true)
  view.setFloat32(offset + 8, values[2], true)
  view.setFloat32(offset + 12, values[3], true)
}

const put2 = (view, offset, values) => {
  view.setFloat32(offset, values[0], true)
  view.setFloat32(offset + 4, values[1], true)
}

export const push_constants = async (renderer, cmd, values, mode = values.mode ?? 0) => {
  const scratch = push_scratch(renderer)
  const view = scratch.pushView
  put4(view, 0, values.dst)
  put4(view, 16, values.src)
  put4(view, 32, values.color)
  put4(view, 48, values.target)
  put2(view, 64, values.srcSize ?? DEFAULT_SRC_SIZE)
  view.setUint32(72, mode, true)
  view.setUint32(76, values.linear ?? 0, true)
  put4(view, 80, values.maskSrc ?? DEFAULT_MASK_SRC)
  put2(view, 96, values.maskSize ?? DEFAULT_SRC_SIZE)
  await renderer.shim.write_bytes(scratch.push, scratch.pushBytes)
  await renderer.fn.pushConstants(
    cmd, renderer.pipelineLayout, STAGE_VERTEX_FRAGMENT, 0, PUSH_CONSTANT_SIZE, scratch.push,
  )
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

const bind_scratch = (renderer) => {
  const scratch = renderer.scratch
  if (scratch.bindBytes === undefined) {
    scratch.bindBytes = new Uint8Array(8)
    scratch.bindView = new DataView(scratch.bindBytes.buffer)
  }
  return scratch
}

export const bind_set = async (renderer, cmd, set) => {
  if (renderer.boundSet === set) return
  const scratch = bind_scratch(renderer)
  scratch.bindView.setBigUint64(0, set, true)
  await renderer.shim.write_bytes(renderer.scratch.handles, scratch.bindBytes)
  await renderer.fn.bindSet(cmd, 0, renderer.pipelineLayout, 0, 1, renderer.scratch.handles, 0, NULL)
  renderer.boundSet = set
}
