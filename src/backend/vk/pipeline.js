// pipeline — descriptor set layout, pipeline layout, samplers, render pass and
// lazily created graphics pipelines.

import { NULL } from '../shim.js'
import {
  DESCRIPTOR_SET_LAYOUT_CREATE,
  PUSH_CONSTANT_RANGE,
  PIPELINE_LAYOUT_CREATE,
  DESCRIPTOR_SET_LAYOUT_BINDING,
  DESCRIPTOR_POOL_SIZE,
  DESCRIPTOR_POOL_CREATE,
  SAMPLER_CREATE,
  write_descriptor_set_layout_bindings,
  write_descriptor_set_layout_create,
  write_push_constant_range,
  write_pipeline_layout_create,
  write_descriptor_pool_size,
  write_descriptor_pool_create,
  write_sampler_create,
} from './structs.js'
import { create_render_pass } from './pass.js'
import {
  PIPELINE_SHADER_STAGE,
  VERTEX_BINDING,
  VERTEX_ATTRIBUTE,
  VERTEX_INPUT_STATE,
  INPUT_ASSEMBLY_STATE,
  VIEWPORT_STATE,
  RASTERIZATION_STATE,
  MULTISAMPLE_STATE,
  COLOR_BLEND_ATTACHMENT,
  COLOR_BLEND_STATE,
  DYNAMIC_STATE,
  GRAPHICS_PIPELINE_CREATE,
  write_pipeline_shader_stages,
  write_vertex_binding,
  write_vertex_attributes,
  write_vertex_input_state,
  write_input_assembly_state,
  write_viewport_state,
  write_rasterization_state,
  write_multisample_state,
  write_color_blend_attachment,
  write_color_blend_state,
  write_dynamic_state,
  write_graphics_pipeline_create,
} from './gfx.js'
import { entry, check, read_u64, u32_array, u64_array, cstring } from './abi.js'
import {
  SAMPLE_COUNT_1,
  STAGE_VERTEX_FRAGMENT,
  DESCRIPTOR_COMBINED_IMAGE_SAMPLER,
  SHADER_STAGE_FRAGMENT,
  FILTER_NEAREST,
  FILTER_LINEAR,
  MIPMAP_NEAREST,
  ADDRESS_CLAMP_TO_EDGE,
  BORDER_FLOAT_OPAQUE_WHITE,
  PUSH_CONSTANT_SIZE,
  TOPOLOGY_TRIANGLE_LIST,
  VERTEX_RATE_VERTEX,
  POLYGON_FILL,
  CULL_NONE,
  FRONT_FACE_CW,
  DYNAMIC_VIEWPORT,
  DYNAMIC_SCISSOR,
  FORMAT_R32G32_SFLOAT,
  FORMAT_R32G32B32A32_SFLOAT,
  TRIANGLE_STRIDE,
} from './consts.js'
import { resolve_blend, blend_error } from './blends.js'

export const create_objects = async (renderer, shaders) => {
  const ctx = renderer.ctx
  const shim = renderer.shim
  renderer.setLayout = await create_set_layout(ctx, shim)
  renderer.pipelineLayout = await create_pipeline_layout(ctx, shim, renderer.setLayout)
  renderer.samplers = {
    nearest: await create_sampler(ctx, shim, FILTER_NEAREST),
    linear: await create_sampler(ctx, shim, FILTER_LINEAR),
  }
  renderer.renderPass = await create_render_pass(ctx, shim)
  renderer.poolSets = 4096
  renderer.descriptorPool = await create_descriptor_pool(ctx, shim, renderer.poolSets)
  renderer.setCache = new Map()
  renderer.modules = shaders
  renderer.mainName = await cstring(shim, 'main')
  renderer.pipelines = new Map()
  renderer.trianglePipelines = new Map()
}

const create_set_layout = async (ctx, shim) => {
  const bindings = await shim.alloc(DESCRIPTOR_SET_LAYOUT_BINDING.size * 2)
  await write_descriptor_set_layout_bindings(bindings, [
    { binding: 0, type: DESCRIPTOR_COMBINED_IMAGE_SAMPLER, stages: SHADER_STAGE_FRAGMENT },
    { binding: 1, type: DESCRIPTOR_COMBINED_IMAGE_SAMPLER, stages: SHADER_STAGE_FRAGMENT },
  ])
  const info = await shim.alloc(DESCRIPTOR_SET_LAYOUT_CREATE.size)
  await write_descriptor_set_layout_create(info, { count: 2, bindings })
  const create = await entry(ctx, 'vkCreateDescriptorSetLayout', 'i32(i64, ptr, ptr, ptr)')
  const out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateDescriptorSetLayout')
  return read_u64(out)
}

const create_pipeline_layout = async (ctx, shim, setLayout) => {
  const sets = await u64_array(shim, [setLayout])
  const ranges = await shim.alloc(PUSH_CONSTANT_RANGE.size)
  await write_push_constant_range(ranges, { stages: STAGE_VERTEX_FRAGMENT, offset: 0, size: PUSH_CONSTANT_SIZE })
  const info = await shim.alloc(PIPELINE_LAYOUT_CREATE.size)
  await write_pipeline_layout_create(info, { setCount: 1, sets, rangeCount: 1, ranges })
  const create = await entry(ctx, 'vkCreatePipelineLayout', 'i32(i64, ptr, ptr, ptr)')
  const out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreatePipelineLayout')
  return read_u64(out)
}

const create_sampler = async (ctx, shim, filter) => {
  const info = await shim.alloc(SAMPLER_CREATE.size)
  await write_sampler_create(info, {
    filter, mipmapMode: MIPMAP_NEAREST, addressMode: ADDRESS_CLAMP_TO_EDGE, borderColor: BORDER_FLOAT_OPAQUE_WHITE,
  })
  const create = await entry(ctx, 'vkCreateSampler', 'i32(i64, ptr, ptr, ptr)')
  const out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateSampler')
  return read_u64(out)
}

export const create_descriptor_pool = async (ctx, shim, maxSets) => {
  const size = await shim.alloc(DESCRIPTOR_POOL_SIZE.size)
  await write_descriptor_pool_size(size, { type: DESCRIPTOR_COMBINED_IMAGE_SAMPLER, count: maxSets * 2 })
  const info = await shim.alloc(DESCRIPTOR_POOL_CREATE.size)
  await write_descriptor_pool_create(info, { maxSets, sizeCount: 1, sizes: size })
  const create = await entry(ctx, 'vkCreateDescriptorPool', 'i32(i64, ptr, ptr, ptr)')
  const out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateDescriptorPool')
  return read_u64(out)
}

const require_blend = (op, options) => {
  const resolved = resolve_blend(op, options)
  if (resolved === null) throw new Error(blend_error(op))
  return resolved
}

export const get_pipeline = async (renderer, op, options = {}) => {
  const resolved = require_blend(op, options)
  const cached = renderer.pipelines.get(resolved.key)
  if (cached !== undefined) return cached
  const pipeline = await create_graphics_pipeline(renderer, resolved.entry, false)
  renderer.pipelines.set(resolved.key, pipeline)
  return pipeline
}

export const get_triangle_pipeline = async (renderer, op, options = {}) => {
  const resolved = require_blend(op, options)
  const cached = renderer.trianglePipelines.get(resolved.key)
  if (cached !== undefined) return cached
  const pipeline = await create_graphics_pipeline(renderer, resolved.entry, true)
  renderer.trianglePipelines.set(resolved.key, pipeline)
  return pipeline
}

const create_graphics_pipeline = async (renderer, blend, triangles) => {
  const ctx = renderer.ctx
  const shim = renderer.shim
  const stages = await shim.alloc(PIPELINE_SHADER_STAGE.size * 2)
  const modules = triangles
    ? [renderer.modules.triVert, renderer.modules.triFrag]
    : [renderer.modules.composeVert, renderer.modules.composeFrag]
  await write_pipeline_shader_stages(stages, [
    { stage: 0x1, module: modules[0], name: renderer.mainName },
    { stage: SHADER_STAGE_FRAGMENT, module: modules[1], name: renderer.mainName },
  ])
  const vertexInput = await create_vertex_input(renderer, triangles)
  const assembly = await shim.alloc(INPUT_ASSEMBLY_STATE.size)
  await write_input_assembly_state(assembly, { topology: TOPOLOGY_TRIANGLE_LIST })
  const viewport = await shim.alloc(VIEWPORT_STATE.size)
  await write_viewport_state(viewport, {})
  const raster = await shim.alloc(RASTERIZATION_STATE.size)
  await write_rasterization_state(raster, { polygon: POLYGON_FILL, cull: CULL_NONE, frontFace: FRONT_FACE_CW })
  const multisample = await shim.alloc(MULTISAMPLE_STATE.size)
  await write_multisample_state(multisample, { samples: SAMPLE_COUNT_1 })
  const colorBlend = await create_color_blend(renderer, blend)
  const dynamic = await shim.alloc(DYNAMIC_STATE.size)
  const states = await u32_array(shim, [DYNAMIC_VIEWPORT, DYNAMIC_SCISSOR])
  await write_dynamic_state(dynamic, { count: 2, states })
  const info = await shim.alloc(GRAPHICS_PIPELINE_CREATE.size)
  await write_graphics_pipeline_create(info, {
    stageCount: 2, stages, vertexInput, inputAssembly: assembly, viewport,
    rasterization: raster, multisample, colorBlend, dynamic,
    layout: renderer.pipelineLayout, renderPass: renderer.renderPass,
  })
  const create = await entry(ctx, 'vkCreateGraphicsPipelines', 'i32(i64, i64, i32, ptr, ptr, ptr)')
  const out = await shim.alloc(8)
  check(await create(ctx.device, 0n, 1, info, NULL, out), 'vkCreateGraphicsPipelines')
  return read_u64(out)
}

const create_vertex_input = async (renderer, triangles) => {
  const shim = renderer.shim
  const info = await shim.alloc(VERTEX_INPUT_STATE.size)
  if (!triangles) {
    await write_vertex_input_state(info, { bindingCount: 0, attributeCount: 0 })
    return info
  }
  const binding = await shim.alloc(VERTEX_BINDING.size)
  await write_vertex_binding(binding, { binding: 0, stride: TRIANGLE_STRIDE, rate: VERTEX_RATE_VERTEX })
  const attributes = await shim.alloc(VERTEX_ATTRIBUTE.size * 2)
  await write_vertex_attributes(attributes, [
    { location: 0, binding: 0, format: FORMAT_R32G32_SFLOAT, offset: 0 },
    { location: 1, binding: 0, format: FORMAT_R32G32B32A32_SFLOAT, offset: 8 },
  ])
  await write_vertex_input_state(info, {
    bindingCount: 1, bindings: binding, attributeCount: 2, attributes,
  })
  return info
}

const create_color_blend = async (renderer, blend) => {
  const shim = renderer.shim
  const attachment = await shim.alloc(COLOR_BLEND_ATTACHMENT.size)
  await write_color_blend_attachment(attachment, blend)
  const info = await shim.alloc(COLOR_BLEND_STATE.size)
  await write_color_blend_state(info, { attachmentCount: 1, attachments: attachment, constants: [1, 1, 1, 1] })
  return info
}
