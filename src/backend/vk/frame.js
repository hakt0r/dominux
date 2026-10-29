// frame — layout transitions, staging uploads and per-target render passes.

import { NULL } from '../shim.js'
import * as V from '../vkstructs.js'
import { write_buffer_image_copy } from './transfer.js'
import { write_render_pass_begin } from './pass.js'
import { entry, bytes_per_pixel } from './abi.js'
import {
  LAYOUT_UNDEFINED,
  LAYOUT_COLOR_ATTACHMENT_OPTIMAL,
  LAYOUT_SHADER_READ_ONLY_OPTIMAL,
  LAYOUT_TRANSFER_SRC_OPTIMAL,
  LAYOUT_TRANSFER_DST_OPTIMAL,
  STAGE_TOP_OF_PIPE,
  STAGE_FRAGMENT_SHADER,
  STAGE_COLOR_ATTACHMENT_OUTPUT,
  STAGE_TRANSFER,
  ACCESS_SHADER_READ,
  ACCESS_COLOR_ATTACHMENT_READ,
  ACCESS_COLOR_ATTACHMENT_WRITE,
  ACCESS_TRANSFER_READ,
  ACCESS_TRANSFER_WRITE,
  USAGE_TRANSFER_SRC,
  FORMAT_B8G8R8A8_UNORM,
} from './consts.js'
import { ensure_view, ensure_framebuffer } from './images.js'
import { create_buffer, write_buffer } from './buffer.js'
import { record_draw } from './record.js'
import { set_viewport, set_scissor } from './bind.js'

const source_layout = (layout) => {
  if (layout === LAYOUT_COLOR_ATTACHMENT_OPTIMAL) return [STAGE_COLOR_ATTACHMENT_OUTPUT, ACCESS_COLOR_ATTACHMENT_WRITE]
  if (layout === LAYOUT_SHADER_READ_ONLY_OPTIMAL) return [STAGE_FRAGMENT_SHADER, ACCESS_SHADER_READ]
  if (layout === LAYOUT_TRANSFER_SRC_OPTIMAL) return [STAGE_TRANSFER, ACCESS_TRANSFER_READ]
  if (layout === LAYOUT_TRANSFER_DST_OPTIMAL) return [STAGE_TRANSFER, ACCESS_TRANSFER_WRITE]
  return [STAGE_TOP_OF_PIPE, 0]
}

const destination = (layout) => {
  if (layout === LAYOUT_SHADER_READ_ONLY_OPTIMAL) return [STAGE_FRAGMENT_SHADER, ACCESS_SHADER_READ]
  if (layout === LAYOUT_TRANSFER_SRC_OPTIMAL) return [STAGE_TRANSFER, ACCESS_TRANSFER_READ]
  if (layout === LAYOUT_TRANSFER_DST_OPTIMAL) return [STAGE_TRANSFER, ACCESS_TRANSFER_WRITE]
  return [STAGE_COLOR_ATTACHMENT_OUTPUT, ACCESS_COLOR_ATTACHMENT_READ | ACCESS_COLOR_ATTACHMENT_WRITE]
}

export const transition = async (renderer, cmd, image, layout) => {
  const ctx = renderer.ctx
  const old = image.layout ?? LAYOUT_UNDEFINED
  const [srcStage, srcAccess] = source_layout(old)
  const [dstStage, dstAccess] = destination(layout)
  await V.write_image_barrier(renderer.scratch.barrier, {
    srcAccess, dstAccess, oldLayout: old, newLayout: layout, image: image.handle,
  })
  const barrier = await entry(ctx, 'vkCmdPipelineBarrier', 'void(i64, i32, i32, i32, i32, ptr, i32, ptr, i32, ptr)')
  await barrier(cmd, srcStage, dstStage, 0, 0, NULL, 0, NULL, 1, renderer.scratch.barrier)
  image.layout = layout
}

export const record_upload = async (renderer, cmd, op, cleanup) => {
  const ctx = renderer.ctx
  const image = op.image
  const bpp = bytes_per_pixel(image.format)
  const stride = op.stride ?? op.width * bpp
  const bytes = op.bytes instanceof Uint8Array ? op.bytes : new Uint8Array(op.bytes)
  const buffer = await create_buffer(renderer, bytes.length, USAGE_TRANSFER_SRC)
  await write_buffer(buffer, bytes)
  await transition(renderer, cmd, image, LAYOUT_TRANSFER_DST_OPTIMAL)
  await write_buffer_image_copy(renderer.scratch.region, {
    rowLength: stride === op.width * bpp ? 0 : stride / bpp,
    x: op.x, y: op.y, width: op.width, height: op.height,
  })
  const copy = await entry(ctx, 'vkCmdCopyBufferToImage', 'void(i64, i64, i64, i32, i32, ptr)')
  await copy(cmd, buffer.handle, image.handle, LAYOUT_TRANSFER_DST_OPTIMAL, 1, renderer.scratch.region)
  cleanup.push(buffer)
}

const add_source = (sources, image, target) => {
  if (image === undefined || image === null) return
  if (image.handle === target.handle) return
  sources.set(image.handle, image)
}

const collect_sources = (ops, target) => {
  const sources = new Map()
  for (const op of ops) {
    if (op.kind === 'image' || op.kind === 'copy') add_source(sources, op.image, target)
    if (op.kind === 'mask') add_source(sources, op.mask, target)
    if (op.mask !== undefined) add_source(sources, op.mask, target)
  }
  return sources
}

const prepare = async (renderer, cmd, target, ops) => {
  if (target.format !== FORMAT_B8G8R8A8_UNORM) {
    throw new Error(`dominux: render target format ${target.format} is not B8G8R8A8_UNORM`)
  }
  await ensure_view(renderer, target)
  await transition(renderer, cmd, target, LAYOUT_COLOR_ATTACHMENT_OPTIMAL)
  const sources = collect_sources(ops, target)
  if (ops.some((op) => op.kind !== 'triangles')) {
    await ensure_view(renderer, renderer.white)
    sources.set(renderer.white.handle, renderer.white)
  }
  for (const source of sources.values()) {
    await ensure_view(renderer, source)
    await transition(renderer, cmd, source, LAYOUT_SHADER_READ_ONLY_OPTIMAL)
  }
}

export const record_group = async (renderer, cmd, target, ops, cleanup) => {
  const ctx = renderer.ctx
  await prepare(renderer, cmd, target, ops)
  await ensure_framebuffer(renderer, target)
  await write_render_pass_begin(renderer.scratch.passBegin, {
    renderPass: renderer.renderPass, framebuffer: target.framebuffer, width: target.width, height: target.height,
    clearCount: 0, clearValues: null,
  })
  const begin = await entry(ctx, 'vkCmdBeginRenderPass', 'void(i64, ptr, i32)')
  await begin(cmd, renderer.scratch.passBegin, 0)
  await set_viewport(renderer, cmd, target)
  for (const op of ops) {
    const item = op.kind === 'clear'
      ? { kind: 'fill', x: 0, y: 0, width: target.width, height: target.height, color: op.color, op: 'src', clip: op.clip }
      : op
    if (!(await set_scissor(renderer, cmd, target, item.clip))) continue
    await record_draw(renderer, cmd, item, target, cleanup)
  }
  const end = await entry(ctx, 'vkCmdEndRenderPass', 'void(i64)')
  await end(cmd)
}

export const group_ops = (ops) => {
  const groups = new Map()
  for (const op of ops) {
    if (op.kind === 'upload') continue
    const key = op.target.handle
    const group = groups.get(key)
    if (group === undefined) groups.set(key, { target: op.target, ops: [op] })
    else group.ops.push(op)
  }
  return [...groups.values()]
}
