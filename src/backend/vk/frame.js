import { NULL } from '../shim.js'
import * as V from '../vkstructs.js'
import { write_buffer_image_copy, write_image_copy } from './transfer.js'
import { write_render_pass_begin } from './pass.js'
import { bytes_per_pixel, entry } from './abi.js'
import { owned_image } from '../vkimage.js'
import {
  ACCESS_COLOR_ATTACHMENT_READ,
  ACCESS_COLOR_ATTACHMENT_WRITE,
  ACCESS_SHADER_READ,
  ACCESS_TRANSFER_READ,
  ACCESS_TRANSFER_WRITE,
  FORMAT_B8G8R8A8_UNORM,
  IMAGE_TILING_OPTIMAL,
  LAYOUT_COLOR_ATTACHMENT_OPTIMAL,
  LAYOUT_GENERAL,
  LAYOUT_SHADER_READ_ONLY_OPTIMAL,
  LAYOUT_TRANSFER_DST_OPTIMAL,
  LAYOUT_TRANSFER_SRC_OPTIMAL,
  LAYOUT_UNDEFINED,
  STAGE_COLOR_ATTACHMENT_OUTPUT,
  STAGE_FRAGMENT_SHADER,
  STAGE_TOP_OF_PIPE,
  STAGE_TRANSFER,
  USAGE_COLOR_ATTACHMENT,
  USAGE_SAMPLED,
  USAGE_TRANSFER_DST,
  USAGE_TRANSFER_SRC,
} from './consts.js'
import { ensure_framebuffer, ensure_view } from './images.js'
import { create_buffer, free_buffer, write_buffer } from './buffer.js'
import { record_draw } from './record.js'
import { set_scissor, set_viewport } from './bind.js'
const source_layout = (layout) => {
  if (layout === LAYOUT_GENERAL) return [STAGE_TRANSFER, ACCESS_TRANSFER_READ | ACCESS_TRANSFER_WRITE]
  if (layout === LAYOUT_COLOR_ATTACHMENT_OPTIMAL) return [STAGE_COLOR_ATTACHMENT_OUTPUT, ACCESS_COLOR_ATTACHMENT_WRITE]
  if (layout === LAYOUT_SHADER_READ_ONLY_OPTIMAL) return [STAGE_FRAGMENT_SHADER, ACCESS_SHADER_READ]
  if (layout === LAYOUT_TRANSFER_SRC_OPTIMAL) return [STAGE_TRANSFER, ACCESS_TRANSFER_READ]
  if (layout === LAYOUT_TRANSFER_DST_OPTIMAL) return [STAGE_TRANSFER, ACCESS_TRANSFER_WRITE]
  return [STAGE_TOP_OF_PIPE, 0]
}
const destination = (layout) => {
  if (layout === LAYOUT_GENERAL) return [STAGE_TRANSFER, ACCESS_TRANSFER_READ | ACCESS_TRANSFER_WRITE]
  if (layout === LAYOUT_SHADER_READ_ONLY_OPTIMAL) return [STAGE_FRAGMENT_SHADER, ACCESS_SHADER_READ]
  if (layout === LAYOUT_TRANSFER_SRC_OPTIMAL) return [STAGE_TRANSFER, ACCESS_TRANSFER_READ]
  if (layout === LAYOUT_TRANSFER_DST_OPTIMAL) return [STAGE_TRANSFER, ACCESS_TRANSFER_WRITE]
  return [STAGE_COLOR_ATTACHMENT_OUTPUT, ACCESS_COLOR_ATTACHMENT_READ | ACCESS_COLOR_ATTACHMENT_WRITE]
}
export const transition = async (renderer, cmd, image, layout) => {
  const old = image.layout ?? LAYOUT_UNDEFINED
  if (old === layout) return
  const ctx = renderer.ctx, [srcStage, srcAccess] = source_layout(old), [dstStage, dstAccess] = destination(layout)
  await V.write_image_barrier(renderer.scratch.barrier, {
    srcAccess,
    dstAccess,
    oldLayout: old,
    newLayout: layout,
    image: image.handle,
  })
  const barrier = await entry(ctx, 'vkCmdPipelineBarrier', 'void(i64, i32, i32, i32, i32, ptr, i32, ptr, i32, ptr)')
  await barrier(cmd, srcStage, dstStage, 0, 0, NULL, 0, NULL, 1, renderer.scratch.barrier)
  image.layout = layout
}
const upload_bounds = (op, image) => {
  const originX = Math.trunc(op.x)
  const originY = Math.trunc(op.y), left = Math.max(0, originX), top = Math.max(0, originY)
  const right = Math.min(image.width, originX + op.width), bottom = Math.min(image.height, originY + op.height)
  return right > left && bottom > top ? { left, top, right, bottom } : null
}
export const crop_upload = (op, image, bpp) => {
  const bounds = upload_bounds(op, image)
  if (bounds === null) return null
  const width = bounds.right - bounds.left, height = bounds.bottom - bounds.top, x = bounds.left, y = bounds.top
  const bytes = op.bytes instanceof Uint8Array ? op.bytes : new Uint8Array(op.bytes)
  const stride = op.stride ?? op.width * bpp, originX = Math.trunc(op.x), originY = Math.trunc(op.y)
  if (x === originX && y === originY && width === op.width && height === op.height) {
    return { x, y, width, height, stride, bytes }
  }
  const rowBytes = width * bpp, out = new Uint8Array(rowBytes * height), dx = (x - originX) * bpp, dy = y - originY
  for (let row = 0; row < height; row++) {
    const start = (dy + row) * stride + dx
    out.set(bytes.subarray(start, start + rowBytes), row * rowBytes)
  }
  return { x, y, width, height, stride: rowBytes, bytes: out }
}
const UPLOAD_ALIGN = 16, UPLOAD_MIN_BYTES = 64 * 1024
const upload_buffer = async (renderer, size) => {
  const cached = renderer.uploadStaging
  if (cached != null && cached.size >= size) return cached
  if (cached != null) await free_buffer(renderer, cached)
  const buffer = await create_buffer(renderer, Math.max(size, UPLOAD_MIN_BYTES), USAGE_TRANSFER_SRC)
  renderer.uploadStaging = buffer
  return buffer
}
export const prepare_uploads = async (renderer, ops) => {
  const prepared = new Map()
  let size = 0
  for (const op of ops) {
    if (op.kind !== 'upload') continue
    const image = op.image, bpp = bytes_per_pixel(image.format), upload = crop_upload(op, image, bpp)
    if (upload === null) continue
    const offset = (size + UPLOAD_ALIGN - 1) & ~(UPLOAD_ALIGN - 1)
    prepared.set(op, { image, bpp, upload, offset })
    size = offset + upload.bytes.length
  }
  if (prepared.size === 0) return prepared
  const bytes = new Uint8Array(size)
  for (const entry of prepared.values()) bytes.set(entry.upload.bytes, entry.offset)
  const buffer = await upload_buffer(renderer, size)
  await write_buffer(buffer, bytes)
  for (const entry of prepared.values()) entry.buffer = buffer
  return prepared
}
export const record_upload = async (renderer, cmd, prepared) => {
  const ctx = renderer.ctx, { image, bpp, upload, buffer, offset } = prepared
  await transition(renderer, cmd, image, LAYOUT_TRANSFER_DST_OPTIMAL)
  await write_buffer_image_copy(renderer.scratch.region, {
    offset,
    rowLength: upload.stride === upload.width * bpp ? 0 : upload.stride / bpp,
    x: upload.x,
    y: upload.y,
    width: upload.width,
    height: upload.height,
  })
  const copy = await entry(ctx, 'vkCmdCopyBufferToImage', 'void(i64, i64, i64, i32, i32, ptr)')
  await copy(cmd, buffer.handle, image.handle, LAYOUT_TRANSFER_DST_OPTIMAL, 1, renderer.scratch.region)
}
const add_source = (sources, image, target) => {
  if (image == null) return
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
const clamp_box = (box, width, height) => {
  const left = Math.max(0, box.x)
  const top = Math.max(0, box.y), right = Math.min(width, box.x + box.width)
  const bottom = Math.min(height, box.y + box.height)
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null
}
const copy_regions = (op, target) => {
  const dst = op.dst ?? { x: 0, y: 0, width: target.width, height: target.height }
  const src = op.src ?? dst, area = clamp_box(op.clip ?? dst, target.width, target.height)
  if (area === null) return null
  return {
    src: { x: src.x + (area.x - dst.x), y: src.y + (area.y - dst.y), width: area.width, height: area.height },
    dst: area,
  }
}
const overlaps = (left, right) =>
  left.x < right.x + right.width && right.x < left.x + left.width &&
  left.y < right.y + right.height && right.y < left.y + left.height
const copy_region = async (renderer, cmd, source, target, src, dst, srcLayout, dstLayout) => {
  await write_image_copy(renderer.scratch.imageCopy, {
    width: src.width,
    height: src.height,
    srcX: src.x,
    srcY: src.y,
    dstX: dst.x,
    dstY: dst.y,
  })
  const copy = await entry(renderer.ctx, 'vkCmdCopyImage', 'void(i64, i64, i32, i64, i32, i32, ptr)')
  await copy(cmd, source.handle, srcLayout, target.handle, dstLayout, 1, renderer.scratch.imageCopy)
}
const scratch_of = async (renderer, target, slot) => {
  const key = `${slot}:${target.format}:${target.width}x${target.height}`, cached = renderer.scratchCopies.get(key)
  if (cached !== undefined) return cached
  const image = await owned_image(renderer.ctx, {
    width: target.width,
    height: target.height,
    format: target.format,
    tiling: IMAGE_TILING_OPTIMAL,
    usage: USAGE_TRANSFER_SRC | USAGE_TRANSFER_DST | USAGE_SAMPLED,
  })
  if (image instanceof Error) throw image
  renderer.scratchCopies.set(key, image)
  return image
}
const snapshot = async (renderer, cmd, target, slot) => {
  const scratch = await scratch_of(renderer, target, slot)
  const whole = { x: 0, y: 0, width: target.width, height: target.height }
  await transition(renderer, cmd, target, LAYOUT_TRANSFER_SRC_OPTIMAL)
  await transition(renderer, cmd, scratch, LAYOUT_TRANSFER_DST_OPTIMAL)
  await copy_region(
    renderer,
    cmd,
    target,
    scratch,
    whole,
    whole,
    LAYOUT_TRANSFER_SRC_OPTIMAL,
    LAYOUT_TRANSFER_DST_OPTIMAL,
  )
  await ensure_view(renderer, scratch)
  await transition(renderer, cmd, scratch, LAYOUT_SHADER_READ_ONLY_OPTIMAL)
  return scratch
}
const samples_target = (op, target) =>
  (op.kind === 'image' && op.image !== undefined && op.image.handle === target.handle) ||
  (op.mask != null && op.mask.handle === target.handle)
const detach = async (renderer, cmd, target, op) => {
  let item = op
  if (op.kind === 'image' && op.image !== undefined && op.image.handle === target.handle) {
    const snapped = await snapshot(renderer, cmd, target, 'image')
    item = { ...item, image: { ...snapped, opaque: op.image.opaque } }
  }
  if (op.mask != null && op.mask.handle === target.handle) {
    item = { ...item, mask: await snapshot(renderer, cmd, target, 'mask') }
  }
  return item
}
const record_self_copy = async (renderer, cmd, target, regions) => {
  const { src, dst } = regions
  if (!overlaps(src, dst)) {
    await transition(renderer, cmd, target, LAYOUT_GENERAL)
    await copy_region(renderer, cmd, target, target, src, dst, LAYOUT_GENERAL, LAYOUT_GENERAL)
    return
  }
  const scratch = await scratch_of(renderer, target, 'copy')
  const origin = { x: 0, y: 0, width: src.width, height: src.height }
  await transition(renderer, cmd, target, LAYOUT_TRANSFER_SRC_OPTIMAL)
  await transition(renderer, cmd, scratch, LAYOUT_TRANSFER_DST_OPTIMAL)
  await copy_region(
    renderer,
    cmd,
    target,
    scratch,
    src,
    origin,
    LAYOUT_TRANSFER_SRC_OPTIMAL,
    LAYOUT_TRANSFER_DST_OPTIMAL,
  )
  await transition(renderer, cmd, scratch, LAYOUT_TRANSFER_SRC_OPTIMAL)
  await transition(renderer, cmd, target, LAYOUT_TRANSFER_DST_OPTIMAL)
  await copy_region(
    renderer,
    cmd,
    scratch,
    target,
    origin,
    dst,
    LAYOUT_TRANSFER_SRC_OPTIMAL,
    LAYOUT_TRANSFER_DST_OPTIMAL,
  )
}
const self_copy = (op, target) => op.kind === 'copy' && op.image != null && op.image.handle === target.handle
export const render_area_of = (ops, target) => {
  const whole = { x: 0, y: 0, width: target.width, height: target.height }
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const op of ops) {
    if (self_copy(op, target)) continue
    const box = clamp_box(op.clip ?? whole, target.width, target.height)
    if (box === null) continue
    left = Math.min(left, box.x)
    top = Math.min(top, box.y)
    right = Math.max(right, box.x + box.width)
    bottom = Math.max(bottom, box.y + box.height)
  }
  if (!(right > left) || !(bottom > top)) return whole
  return { x: left, y: top, width: right - left, height: bottom - top }
}
const begin_pass = async (renderer, cmd, target, area) => {
  await transition(renderer, cmd, target, LAYOUT_COLOR_ATTACHMENT_OPTIMAL)
  await write_render_pass_begin(renderer.scratch.passBegin, {
    renderPass: renderer.renderPass,
    framebuffer: target.framebuffer,
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
    clearCount: 0,
    clearValues: null,
  })
  const begin = await entry(renderer.ctx, 'vkCmdBeginRenderPass', 'void(i64, ptr, i32)')
  await begin(cmd, renderer.scratch.passBegin, 0)
  await set_viewport(renderer, cmd, target)
}
const end_pass = async (renderer, cmd) => {
  const end = await entry(renderer.ctx, 'vkCmdEndRenderPass', 'void(i64)')
  await end(cmd)
}
export const validate_render_target = (target) => {
  if (target.format !== FORMAT_B8G8R8A8_UNORM) {
    return new Error(`dominux: render target format ${target.format} is not B8G8R8A8_UNORM`)
  }
  if (typeof target.usage === 'number' && (target.usage & USAGE_COLOR_ATTACHMENT) === 0) {
    return new Error(`dominux: render target lacks COLOR_ATTACHMENT usage (usage=${target.usage})`)
  }
  return null
}
const prepare = async (renderer, cmd, target, ops) => {
  const invalid = validate_render_target(target)
  if (invalid !== null) throw invalid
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
  await prepare(renderer, cmd, target, ops)
  await ensure_framebuffer(renderer, target)
  const area = render_area_of(ops, target)
  let open = false
  for (const op of ops) {
    if (self_copy(op, target)) {
      if (open) {
        await end_pass(renderer, cmd)
        open = false
      }
      const regions = copy_regions(op, target)
      if (regions !== null) await record_self_copy(renderer, cmd, target, regions)
      continue
    }
    let source = op
    if (samples_target(op, target)) {
      if (open) {
        await end_pass(renderer, cmd)
        open = false
      }
      source = await detach(renderer, cmd, target, op)
    }
    if (!open) {
      await begin_pass(renderer, cmd, target, area)
      open = true
    }
    const item = source.kind === 'clear'
      ? {
        kind: 'fill',
        x: 0,
        y: 0,
        width: target.width,
        height: target.height,
        color: source.color,
        op: 'src',
        clip: source.clip,
      }
      : source
    if (!(await set_scissor(renderer, cmd, target, item.clip))) continue
    await record_draw(renderer, cmd, item, target, cleanup)
  }
  if (open) await end_pass(renderer, cmd)
}
