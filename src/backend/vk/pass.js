// pass — render pass, framebuffer attachment and subpass structs.

import { write } from '../vkbase.js'
import { ST } from '../vkbase.js'
import { NULL } from '../shim.js'
import { entry, check, read_u64 } from './abi.js'
import {
  FORMAT_B8G8R8A8_UNORM,
  LAYOUT_COLOR_ATTACHMENT_OPTIMAL,
  SAMPLE_COUNT_1,
  LOAD_OP_LOAD,
  STORE_OP_STORE,
  BIND_POINT_GRAPHICS,
} from './consts.js'

export const ATTACHMENT_DESCRIPTION = Object.freeze({
  size: 36, flags: 0, format: 4, samples: 8, loadOp: 12, storeOp: 16,
  stencilLoadOp: 20, stencilStoreOp: 24, initial: 28, final: 32,
})
export const ATTACHMENT_REFERENCE = Object.freeze({ size: 8, attachment: 0, layout: 4 })
export const SUBPASS_DESCRIPTION = Object.freeze({
  size: 72, flags: 0, bindPoint: 4, inputCount: 8, inputs: 16, colorCount: 24,
  colors: 32, resolve: 40, depth: 48, preserveCount: 56, preserve: 64,
})
export const SUBPASS_DEPENDENCY = Object.freeze({
  size: 28, srcSubpass: 0, dstSubpass: 4, srcStage: 8, dstStage: 12,
  srcAccess: 16, dstAccess: 20, flags: 24,
})
export const RENDER_PASS_CREATE = Object.freeze({
  size: 64, sType: 0, pNext: 8, flags: 16, attachCount: 20, attachments: 24,
  subpassCount: 32, subpasses: 40, dependencyCount: 48, dependencies: 56,
})
export const RENDER_PASS_BEGIN = Object.freeze({
  size: 64, sType: 0, pNext: 8, renderPass: 16, framebuffer: 24, area: 32,
  clearCount: 48, clears: 56,
})

export const write_attachment_description = (ptr, info) =>
  write(ptr, ATTACHMENT_DESCRIPTION.size, [
    ['u32', ATTACHMENT_DESCRIPTION.flags, 0],
    ['u32', ATTACHMENT_DESCRIPTION.format, info.format],
    ['u32', ATTACHMENT_DESCRIPTION.samples, info.samples],
    ['u32', ATTACHMENT_DESCRIPTION.loadOp, info.loadOp],
    ['u32', ATTACHMENT_DESCRIPTION.storeOp, info.storeOp],
    ['u32', ATTACHMENT_DESCRIPTION.stencilLoadOp, info.loadOp],
    ['u32', ATTACHMENT_DESCRIPTION.stencilStoreOp, info.storeOp],
    ['u32', ATTACHMENT_DESCRIPTION.initial, info.initial],
    ['u32', ATTACHMENT_DESCRIPTION.final, info.final],
  ])

export const write_attachment_reference = (ptr, info) =>
  write(ptr, ATTACHMENT_REFERENCE.size, [
    ['u32', ATTACHMENT_REFERENCE.attachment, info.attachment],
    ['u32', ATTACHMENT_REFERENCE.layout, info.layout],
  ])

export const write_subpass_description = (ptr, info) =>
  write(ptr, SUBPASS_DESCRIPTION.size, [
    ['u32', SUBPASS_DESCRIPTION.flags, 0],
    ['u32', SUBPASS_DESCRIPTION.bindPoint, info.bindPoint],
    ['u32', SUBPASS_DESCRIPTION.inputCount, 0],
    ['ptr', SUBPASS_DESCRIPTION.inputs, null],
    ['u32', SUBPASS_DESCRIPTION.colorCount, info.colorCount],
    ['ptr', SUBPASS_DESCRIPTION.colors, info.colors],
    ['ptr', SUBPASS_DESCRIPTION.resolve, null],
    ['ptr', SUBPASS_DESCRIPTION.depth, null],
    ['u32', SUBPASS_DESCRIPTION.preserveCount, 0],
    ['ptr', SUBPASS_DESCRIPTION.preserve, null],
  ])

export const write_subpass_dependency = (ptr, info) =>
  write(ptr, SUBPASS_DEPENDENCY.size, [
    ['u32', SUBPASS_DEPENDENCY.srcSubpass, info.srcSubpass],
    ['u32', SUBPASS_DEPENDENCY.dstSubpass, info.dstSubpass],
    ['u32', SUBPASS_DEPENDENCY.srcStage, info.srcStage],
    ['u32', SUBPASS_DEPENDENCY.dstStage, info.dstStage],
    ['u32', SUBPASS_DEPENDENCY.srcAccess, info.srcAccess],
    ['u32', SUBPASS_DEPENDENCY.dstAccess, info.dstAccess],
    ['u32', SUBPASS_DEPENDENCY.flags, 0],
  ])

export const write_render_pass_create = (ptr, info) =>
  write(ptr, RENDER_PASS_CREATE.size, [
    ['u32', RENDER_PASS_CREATE.sType, ST.renderPassCreate],
    ['ptr', RENDER_PASS_CREATE.pNext, info.pNext],
    ['u32', RENDER_PASS_CREATE.flags, 0],
    ['u32', RENDER_PASS_CREATE.attachCount, info.attachCount],
    ['ptr', RENDER_PASS_CREATE.attachments, info.attachments],
    ['u32', RENDER_PASS_CREATE.subpassCount, info.subpassCount],
    ['ptr', RENDER_PASS_CREATE.subpasses, info.subpasses],
    ['u32', RENDER_PASS_CREATE.dependencyCount, info.dependencyCount],
    ['ptr', RENDER_PASS_CREATE.dependencies, info.dependencies],
  ])

export const write_render_pass_begin = (ptr, info) =>
  write(ptr, RENDER_PASS_BEGIN.size, [
    ['u32', RENDER_PASS_BEGIN.sType, ST.renderPassBegin],
    ['ptr', RENDER_PASS_BEGIN.pNext, info.pNext],
    ['u64', RENDER_PASS_BEGIN.renderPass, info.renderPass],
    ['u64', RENDER_PASS_BEGIN.framebuffer, info.framebuffer],
    ['i32', RENDER_PASS_BEGIN.area, info.x ?? 0],
    ['i32', RENDER_PASS_BEGIN.area + 4, info.y ?? 0],
    ['u32', RENDER_PASS_BEGIN.area + 8, info.width],
    ['u32', RENDER_PASS_BEGIN.area + 12, info.height],
    ['u32', RENDER_PASS_BEGIN.clearCount, info.clearCount],
    ['ptr', RENDER_PASS_BEGIN.clears, info.clearValues],
  ])

export const create_render_pass = async (ctx, shim) => {
  const attachment = await shim.alloc(ATTACHMENT_DESCRIPTION.size)
  await write_attachment_description(attachment, {
    format: FORMAT_B8G8R8A8_UNORM, samples: SAMPLE_COUNT_1, loadOp: LOAD_OP_LOAD, storeOp: STORE_OP_STORE,
    initial: LAYOUT_COLOR_ATTACHMENT_OPTIMAL, final: LAYOUT_COLOR_ATTACHMENT_OPTIMAL,
  })
  const reference = await shim.alloc(ATTACHMENT_REFERENCE.size)
  await write_attachment_reference(reference, { attachment: 0, layout: LAYOUT_COLOR_ATTACHMENT_OPTIMAL })
  const subpass = await shim.alloc(SUBPASS_DESCRIPTION.size)
  await write_subpass_description(subpass, { bindPoint: BIND_POINT_GRAPHICS, colorCount: 1, colors: reference })
  const info = await shim.alloc(RENDER_PASS_CREATE.size)
  await write_render_pass_create(info, {
    attachCount: 1, attachments: attachment,
    subpassCount: 1, subpasses: subpass,
    dependencyCount: 0, dependencies: null,
  })
  const create = await entry(ctx, 'vkCreateRenderPass', 'i32(i64, ptr, ptr, ptr)')
  const out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateRenderPass')
  return read_u64(out)
}
