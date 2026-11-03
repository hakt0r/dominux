// record — translate fill/image/mask/copy/triangle operations into draw commands.

import { write_bytes } from '../shim.js'
import { entry, color_floats } from './abi.js'
import {
  USAGE_VERTEX_BUFFER,
  mask_channel,
} from './consts.js'
import { create_buffer, write_buffer } from './buffer.js'
import { get_pipeline, get_triangle_pipeline } from './pipeline.js'
import { allocate_set, bind_set, push_constants } from './bind.js'

const rect = (source) => [
  source.x ?? 0, source.y ?? 0, source.width ?? 0, source.height ?? 0,
]

const mask_area = (mask, source) => source ?? { x: 0, y: 0, width: mask.width, height: mask.height }

const NO_MASK = Object.freeze({
  maskSrc: Object.freeze([0, 0, 1, 1]),
  maskSize: Object.freeze([1, 1]),
  maskAlpha: 0,
})

const mask_details = (mask) => mask === null
  ? NO_MASK
  : {
    maskSrc: rect(mask_area(mask.image, mask.rect)),
    maskSize: [mask.image.width, mask.image.height],
    maskAlpha: mask_channel(mask.image.format),
  }

const normalize = (op, target) => {
  if (op.kind === 'fill') {
    return {
      mode: 0, blend: op.op ?? 'src',
      dst: [op.x, op.y, op.width, op.height], src: [0, 0, 0, 0],
      target: [target.width, target.height, 0, 0], srcSize: [1, 1], linear: 0,
      color: color_floats(op.color ?? 0xff000000), texture: null, mask: null,
      ...mask_details(null),
    }
  }
  if (op.kind === 'mask') {
    const src = op.maskSrc ?? { x: 0, y: 0, width: op.mask.width, height: op.mask.height }
    return {
      mode: 2, blend: op.op ?? 'over',
      dst: rect(op.dst), src: rect(src),
      target: [target.width, target.height, 0, 0],
      srcSize: [op.mask.width, op.mask.height], linear: 0,
      color: color_floats(op.color ?? 0xffffffff), texture: null, mask: op.mask,
      ...mask_details({ image: op.mask, rect: src }),
    }
  }
  const image = op.image
  const src = op.src ?? { x: 0, y: 0, width: image.width, height: image.height }
  const dst = op.dst ?? { x: 0, y: 0, width: image.width, height: image.height }
  const copy = op.kind === 'copy'
  const linear = (op.filter ?? 'nearest') === 'linear' ? 1 : 0
  const mask = op.mask ?? null
  const details = mask === null ? mask_details(null) : mask_details({ image: mask, rect: op.maskSrc })
  return {
    mode: mask !== null ? 3 : 1, blend: op.op ?? (copy ? 'src' : 'over'),
    opaque: op.opaque === true || image.opaque === true ? 8 : 0,
    dst: rect(dst), src: rect(src),
    target: [target.width, target.height, 0, 0],
    srcSize: [image.width, image.height], linear,
    color: color_floats(copy ? 0 : (op.color ?? 0)),
    texture: image, mask,
    ...details,
  }
}

const bind_pipeline = async (renderer, cmd, pipeline) => {
  if (renderer.boundPipeline === pipeline) return
  await renderer.fn.bindPipeline(cmd, 0, pipeline)
  renderer.boundPipeline = pipeline
}

const draw = async (renderer, cmd, count) => {
  await renderer.fn.draw(cmd, count, 1, 0, 0)
}

const vertex_color = (vertex, fallback) => {
  if (vertex.color !== undefined) return color_floats(vertex.color)
  if (vertex.r !== undefined || vertex.a !== undefined) return [vertex.r ?? 0, vertex.g ?? 0, vertex.b ?? 0, vertex.a ?? 1]
  return fallback
}

const normalize_vertex = (vertex, fallback) => {
  if (Array.isArray(vertex)) return vertex.length >= 6 ? vertex : [vertex[0], vertex[1], ...fallback]
  return [vertex.x, vertex.y, ...vertex_color(vertex, fallback)]
}

const record_triangles = async (renderer, cmd, op, target, cleanup) => {
  const vertices = op.vertices ?? []
  if (vertices.length === 0) return
  const fallback = color_floats(op.color ?? 0xffffffff)
  const data = new Float32Array(vertices.length * 6)
  vertices.forEach((vertex, index) => data.set(normalize_vertex(vertex, fallback), index * 6))
  const buffer = await create_buffer(renderer, data.byteLength, USAGE_VERTEX_BUFFER)
  await write_buffer(buffer, new Uint8Array(data.buffer))
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, buffer.handle, true)
  await write_bytes(renderer.scratch.handles, bytes)
  const bindBuffer = await entry(renderer.ctx, 'vkCmdBindVertexBuffers', 'void(i64, i32, i32, ptr, ptr)')
  await bindBuffer(cmd, 0, 1, renderer.scratch.handles, renderer.scratch.offsets)
  await bind_pipeline(renderer, cmd, await get_triangle_pipeline(renderer, op.op ?? 'over'))
  await push_constants(renderer, cmd, {
    dst: [0, 0, 0, 0], src: [0, 0, 0, 0], color: [0, 0, 0, 0],
    target: [target.width, target.height, 0, 0], srcSize: [1, 1], mode: 0, linear: 0,
  })
  await draw(renderer, cmd, vertices.length)
  cleanup.push(buffer)
}

export const record_draw = async (renderer, cmd, op, target, cleanup) => {
  if (op.kind === 'triangles') return record_triangles(renderer, cmd, op, target, cleanup)
  const spec = normalize(op, target)
  const texture = spec.texture ?? renderer.white
  const mask = spec.mask ?? renderer.white
  const set = await allocate_set(renderer, texture, mask, spec.linear === 1 ? 'linear' : 'nearest')
  await bind_pipeline(renderer, cmd, await get_pipeline(renderer, spec.blend, { disjoint: true }))
  await bind_set(renderer, cmd, set)
  await push_constants(renderer, cmd, spec, spec.mode | spec.maskAlpha | (spec.opaque ?? 0))
  await draw(renderer, cmd, 6)
}

export const ensure_pipeline = async (renderer, op) => {
  if (op.kind === 'triangles') {
    await get_triangle_pipeline(renderer, op.op ?? 'over')
    return
  }
  const blend = op.kind === 'fill' || op.kind === 'copy' ? (op.op ?? 'src') : (op.op ?? 'over')
  await get_pipeline(renderer, blend, { disjoint: true })
}
