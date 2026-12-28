import { ST, write_layout } from '../vkbase.js'
import { NULL } from '../shim.js'
import { check, entry, read_u64 } from './abi.js'
import {
  BIND_POINT_GRAPHICS,
  FORMAT_B8G8R8A8_UNORM,
  LAYOUT_COLOR_ATTACHMENT_OPTIMAL,
  LOAD_OP_LOAD,
  SAMPLE_COUNT_1,
  STORE_OP_STORE,
} from './consts.js'
const ATTACHMENT_DESCRIPTION = Object.freeze({
  size: 36,
  flags: 0,
  format: 4,
  samples: 8,
  loadOp: 12,
  storeOp: 16,
  stencilLoadOp: 20,
  stencilStoreOp: 24,
  initial: 28,
  final: 32,
})
const ATTACHMENT_REFERENCE = Object.freeze({ size: 8, attachment: 0, layout: 4 })
const SUBPASS_DESCRIPTION = Object.freeze({
  size: 72,
  flags: 0,
  bindPoint: 4,
  inputCount: 8,
  inputs: 16,
  colorCount: 24,
  colors: 32,
  resolve: 40,
  depth: 48,
  preserveCount: 56,
  preserve: 64,
})
const RENDER_PASS_CREATE = Object.freeze({
  size: 64,
  sType: 0,
  pNext: 8,
  flags: 16,
  attachCount: 20,
  attachments: 24,
  subpassCount: 32,
  subpasses: 40,
  dependencyCount: 48,
  dependencies: 56,
})
export const RENDER_PASS_BEGIN = Object.freeze({
  size: 64,
  sType: 0,
  pNext: 8,
  renderPass: 16,
  framebuffer: 24,
  area: 32,
  clearCount: 48,
  clears: 56,
})
const write_attachment_description = (ptr, info) =>
  write_layout(ptr, ATTACHMENT_DESCRIPTION, [
    ['u32', 'flags', 0],
    ['u32', 'format', info.format],
    ['u32', 'samples', info.samples],
    ['u32', 'loadOp', info.loadOp],
    ['u32', 'storeOp', info.storeOp],
    ['u32', 'stencilLoadOp', info.loadOp],
    ['u32', 'stencilStoreOp', info.storeOp],
    ['u32', 'initial', info.initial],
    ['u32', 'final', info.final],
  ])
const write_attachment_reference = (ptr, info) =>
  write_layout(ptr, ATTACHMENT_REFERENCE, [
    ['u32', 'attachment', info.attachment],
    ['u32', 'layout', info.layout],
  ])
const write_subpass_description = (ptr, info) =>
  write_layout(ptr, SUBPASS_DESCRIPTION, [
    ['u32', 'flags', 0],
    ['u32', 'bindPoint', info.bindPoint],
    ['u32', 'inputCount', 0],
    ['ptr', 'inputs', null],
    ['u32', 'colorCount', info.colorCount],
    ['ptr', 'colors', info.colors],
    ['ptr', 'resolve', null],
    ['ptr', 'depth', null],
    ['u32', 'preserveCount', 0],
    ['ptr', 'preserve', null],
  ])
const write_render_pass_create = (ptr, info) =>
  write_layout(ptr, RENDER_PASS_CREATE, [
    ['u32', 'sType', ST.renderPassCreate],
    ['ptr', 'pNext', info.pNext],
    ['u32', 'flags', 0],
    ['u32', 'attachCount', info.attachCount],
    ['ptr', 'attachments', info.attachments],
    ['u32', 'subpassCount', info.subpassCount],
    ['ptr', 'subpasses', info.subpasses],
    ['u32', 'dependencyCount', info.dependencyCount],
    ['ptr', 'dependencies', info.dependencies],
  ])
export const write_render_pass_begin = (ptr, info) =>
  write_layout(ptr, RENDER_PASS_BEGIN, [
    ['u32', 'sType', ST.renderPassBegin],
    ['ptr', 'pNext', info.pNext],
    ['u64', 'renderPass', info.renderPass],
    ['u64', 'framebuffer', info.framebuffer],
    ['i32', 'area', info.x ?? 0],
    ['i32', RENDER_PASS_BEGIN.area + 4, info.y ?? 0],
    ['u32', RENDER_PASS_BEGIN.area + 8, info.width],
    ['u32', RENDER_PASS_BEGIN.area + 12, info.height],
    ['u32', 'clearCount', info.clearCount],
    ['ptr', 'clears', info.clearValues],
  ])
export const create_render_pass = async (ctx, shim) => {
  const attachment = await shim.alloc(ATTACHMENT_DESCRIPTION.size)
  await write_attachment_description(attachment, {
    format: FORMAT_B8G8R8A8_UNORM,
    samples: SAMPLE_COUNT_1,
    loadOp: LOAD_OP_LOAD,
    storeOp: STORE_OP_STORE,
    initial: LAYOUT_COLOR_ATTACHMENT_OPTIMAL,
    final: LAYOUT_COLOR_ATTACHMENT_OPTIMAL,
  })
  const reference = await shim.alloc(ATTACHMENT_REFERENCE.size)
  await write_attachment_reference(reference, { attachment: 0, layout: LAYOUT_COLOR_ATTACHMENT_OPTIMAL })
  const subpass = await shim.alloc(SUBPASS_DESCRIPTION.size)
  await write_subpass_description(subpass, { bindPoint: BIND_POINT_GRAPHICS, colorCount: 1, colors: reference })
  const info = await shim.alloc(RENDER_PASS_CREATE.size)
  await write_render_pass_create(info, {
    attachCount: 1,
    attachments: attachment,
    subpassCount: 1,
    subpasses: subpass,
    dependencyCount: 0,
    dependencies: null,
  })
  const create = await entry(ctx, 'vkCreateRenderPass', 'i32(i64, ptr, ptr, ptr)'), out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateRenderPass')
  return read_u64(out)
}
