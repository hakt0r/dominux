// gfx — graphics pipeline structs and dynamic viewport/scissor state.

import { write } from '../vkbase.js'
import { ST } from '../vkbase.js'

export const SHADER_MODULE_CREATE = Object.freeze({
  size: 40, sType: 0, pNext: 8, flags: 16, codeSize: 24, code: 32,
})
export const PIPELINE_SHADER_STAGE = Object.freeze({
  size: 48, sType: 0, pNext: 8, flags: 16, stage: 20, module: 24, name: 32, spec: 40,
})
export const VERTEX_BINDING = Object.freeze({ size: 12, binding: 0, stride: 4, rate: 8 })
export const VERTEX_ATTRIBUTE = Object.freeze({ size: 16, location: 0, binding: 4, format: 8, offset: 12 })
export const VERTEX_INPUT_STATE = Object.freeze({
  size: 48, sType: 0, pNext: 8, flags: 16, bindingCount: 20, bindings: 24,
  attributeCount: 32, attributes: 40,
})
export const INPUT_ASSEMBLY_STATE = Object.freeze({
  size: 32, sType: 0, pNext: 8, flags: 16, topology: 20, restart: 24,
})
export const VIEWPORT_STATE = Object.freeze({
  size: 48, sType: 0, pNext: 8, flags: 16, viewportCount: 20, viewports: 24,
  scissorCount: 32, scissors: 40,
})
export const RASTERIZATION_STATE = Object.freeze({
  size: 64, sType: 0, pNext: 8, flags: 16, depthClamp: 20, discard: 24, polygon: 28,
  cull: 32, frontFace: 36, depthBias: 40, biasConstant: 44, biasClamp: 48,
  biasSlope: 52, lineWidth: 56,
})
export const MULTISAMPLE_STATE = Object.freeze({
  size: 48, sType: 0, pNext: 8, flags: 16, samples: 20, sampleShading: 24,
  minSampleShading: 28, sampleMask: 32, alphaToCoverage: 40, alphaToOne: 44,
})
export const COLOR_BLEND_ATTACHMENT = Object.freeze({
  size: 32, blendEnable: 0, srcColor: 4, dstColor: 8, colorOp: 12,
  srcAlpha: 16, dstAlpha: 20, alphaOp: 24, writeMask: 28,
})
export const COLOR_BLEND_STATE = Object.freeze({
  size: 56, sType: 0, pNext: 8, flags: 16, logicEnable: 20, logicOp: 24,
  attachmentCount: 28, attachments: 32, constants: 40,
})
export const DYNAMIC_STATE = Object.freeze({
  size: 32, sType: 0, pNext: 8, flags: 16, count: 20, states: 24,
})
export const GRAPHICS_PIPELINE_CREATE = Object.freeze({
  size: 144, sType: 0, pNext: 8, flags: 16, stageCount: 20, stages: 24,
  vertexInput: 32, inputAssembly: 40, tessellation: 48, viewport: 56,
  rasterization: 64, multisample: 72, depthStencil: 80, colorBlend: 88,
  dynamic: 96, layout: 104, renderPass: 112, subpass: 120,
  basePipeline: 128, basePipelineIndex: 136,
})

export const write_shader_module_create = (ptr, info) =>
  write(ptr, SHADER_MODULE_CREATE.size, [
    ['u32', SHADER_MODULE_CREATE.sType, ST.shaderModuleCreate],
    ['ptr', SHADER_MODULE_CREATE.pNext, null],
    ['u32', SHADER_MODULE_CREATE.flags, 0],
    ['u64', SHADER_MODULE_CREATE.codeSize, info.codeSize],
    ['ptr', SHADER_MODULE_CREATE.code, info.code],
  ])

export const write_pipeline_shader_stage = (ptr, info) =>
  write(ptr, PIPELINE_SHADER_STAGE.size, [
    ['u32', PIPELINE_SHADER_STAGE.sType, ST.pipelineShaderStageCreate],
    ['ptr', PIPELINE_SHADER_STAGE.pNext, null],
    ['u32', PIPELINE_SHADER_STAGE.flags, 0],
    ['u32', PIPELINE_SHADER_STAGE.stage, info.stage],
    ['u64', PIPELINE_SHADER_STAGE.module, info.module],
    ['ptr', PIPELINE_SHADER_STAGE.name, info.name],
    ['ptr', PIPELINE_SHADER_STAGE.spec, null],
  ])

export const write_vertex_binding = (ptr, info) =>
  write(ptr, VERTEX_BINDING.size, [
    ['u32', VERTEX_BINDING.binding, info.binding],
    ['u32', VERTEX_BINDING.stride, info.stride],
    ['u32', VERTEX_BINDING.rate, info.rate],
  ])

export const write_vertex_attribute = (ptr, info) =>
  write(ptr, VERTEX_ATTRIBUTE.size, [
    ['u32', VERTEX_ATTRIBUTE.location, info.location],
    ['u32', VERTEX_ATTRIBUTE.binding, info.binding],
    ['u32', VERTEX_ATTRIBUTE.format, info.format],
    ['u32', VERTEX_ATTRIBUTE.offset, info.offset],
  ])

export const write_pipeline_shader_stages = (ptr, list) => {
  const size = PIPELINE_SHADER_STAGE.size
  const fields = []
  list.forEach((item, index) => {
    const base = index * size
    fields.push(
      ['u32', base + PIPELINE_SHADER_STAGE.sType, ST.pipelineShaderStageCreate],
      ['ptr', base + PIPELINE_SHADER_STAGE.pNext, null],
      ['u32', base + PIPELINE_SHADER_STAGE.flags, 0],
      ['u32', base + PIPELINE_SHADER_STAGE.stage, item.stage],
      ['u64', base + PIPELINE_SHADER_STAGE.module, item.module],
      ['ptr', base + PIPELINE_SHADER_STAGE.name, item.name],
      ['ptr', base + PIPELINE_SHADER_STAGE.spec, null],
    )
  })
  return write(ptr, size * list.length, fields)
}

export const write_vertex_attributes = (ptr, list) => {
  const size = VERTEX_ATTRIBUTE.size
  const fields = []
  list.forEach((item, index) => {
    const base = index * size
    fields.push(
      ['u32', base + VERTEX_ATTRIBUTE.location, item.location],
      ['u32', base + VERTEX_ATTRIBUTE.binding, item.binding],
      ['u32', base + VERTEX_ATTRIBUTE.format, item.format],
      ['u32', base + VERTEX_ATTRIBUTE.offset, item.offset],
    )
  })
  return write(ptr, size * list.length, fields)
}

export const write_vertex_input_state = (ptr, info) =>
  write(ptr, VERTEX_INPUT_STATE.size, [
    ['u32', VERTEX_INPUT_STATE.sType, ST.pipelineVertexInputStateCreate],
    ['ptr', VERTEX_INPUT_STATE.pNext, null],
    ['u32', VERTEX_INPUT_STATE.flags, 0],
    ['u32', VERTEX_INPUT_STATE.bindingCount, info.bindingCount],
    ['ptr', VERTEX_INPUT_STATE.bindings, info.bindings],
    ['u32', VERTEX_INPUT_STATE.attributeCount, info.attributeCount],
    ['ptr', VERTEX_INPUT_STATE.attributes, info.attributes],
  ])

export const write_input_assembly_state = (ptr, info) =>
  write(ptr, INPUT_ASSEMBLY_STATE.size, [
    ['u32', INPUT_ASSEMBLY_STATE.sType, ST.pipelineInputAssemblyStateCreate],
    ['ptr', INPUT_ASSEMBLY_STATE.pNext, null],
    ['u32', INPUT_ASSEMBLY_STATE.flags, 0],
    ['u32', INPUT_ASSEMBLY_STATE.topology, info.topology],
    ['u32', INPUT_ASSEMBLY_STATE.restart, 0],
  ])

export const write_viewport_state = (ptr, info) =>
  write(ptr, VIEWPORT_STATE.size, [
    ['u32', VIEWPORT_STATE.sType, ST.pipelineViewportStateCreate],
    ['ptr', VIEWPORT_STATE.pNext, null],
    ['u32', VIEWPORT_STATE.flags, 0],
    ['u32', VIEWPORT_STATE.viewportCount, 1],
    ['ptr', VIEWPORT_STATE.viewports, info.viewports ?? null],
    ['u32', VIEWPORT_STATE.scissorCount, 1],
    ['ptr', VIEWPORT_STATE.scissors, info.scissors ?? null],
  ])

export const write_rasterization_state = (ptr, info) =>
  write(ptr, RASTERIZATION_STATE.size, [
    ['u32', RASTERIZATION_STATE.sType, ST.pipelineRasterizationStateCreate],
    ['ptr', RASTERIZATION_STATE.pNext, null],
    ['u32', RASTERIZATION_STATE.flags, 0],
    ['u32', RASTERIZATION_STATE.depthClamp, 0],
    ['u32', RASTERIZATION_STATE.discard, 0],
    ['u32', RASTERIZATION_STATE.polygon, info.polygon],
    ['u32', RASTERIZATION_STATE.cull, info.cull],
    ['u32', RASTERIZATION_STATE.frontFace, info.frontFace],
    ['u32', RASTERIZATION_STATE.depthBias, 0],
    ['f32', RASTERIZATION_STATE.biasConstant, 0],
    ['f32', RASTERIZATION_STATE.biasClamp, 0],
    ['f32', RASTERIZATION_STATE.biasSlope, 0],
    ['f32', RASTERIZATION_STATE.lineWidth, 1],
  ])

export const write_multisample_state = (ptr, info) =>
  write(ptr, MULTISAMPLE_STATE.size, [
    ['u32', MULTISAMPLE_STATE.sType, ST.pipelineMultisampleStateCreate],
    ['ptr', MULTISAMPLE_STATE.pNext, null],
    ['u32', MULTISAMPLE_STATE.flags, 0],
    ['u32', MULTISAMPLE_STATE.samples, info.samples],
    ['u32', MULTISAMPLE_STATE.sampleShading, 0],
    ['f32', MULTISAMPLE_STATE.minSampleShading, 0],
    ['ptr', MULTISAMPLE_STATE.sampleMask, info.sampleMask ?? null],
    ['u32', MULTISAMPLE_STATE.alphaToCoverage, 0],
    ['u32', MULTISAMPLE_STATE.alphaToOne, 0],
  ])

export const write_color_blend_attachment = (ptr, factors) =>
  write(ptr, COLOR_BLEND_ATTACHMENT.size, [
    ['u32', COLOR_BLEND_ATTACHMENT.blendEnable, 1],
    ['u32', COLOR_BLEND_ATTACHMENT.srcColor, factors.srcColor],
    ['u32', COLOR_BLEND_ATTACHMENT.dstColor, factors.dstColor],
    ['u32', COLOR_BLEND_ATTACHMENT.colorOp, 0],
    ['u32', COLOR_BLEND_ATTACHMENT.srcAlpha, factors.srcAlpha],
    ['u32', COLOR_BLEND_ATTACHMENT.dstAlpha, factors.dstAlpha],
    ['u32', COLOR_BLEND_ATTACHMENT.alphaOp, 0],
    ['u32', COLOR_BLEND_ATTACHMENT.writeMask, factors.writeMask],
  ])

export const write_color_blend_state = (ptr, info) =>
  write(ptr, COLOR_BLEND_STATE.size, [
    ['u32', COLOR_BLEND_STATE.sType, ST.pipelineColorBlendStateCreate],
    ['ptr', COLOR_BLEND_STATE.pNext, null],
    ['u32', COLOR_BLEND_STATE.flags, 0],
    ['u32', COLOR_BLEND_STATE.logicEnable, 0],
    ['u32', COLOR_BLEND_STATE.logicOp, 0],
    ['u32', COLOR_BLEND_STATE.attachmentCount, info.attachmentCount],
    ['ptr', COLOR_BLEND_STATE.attachments, info.attachments],
    ['f32', COLOR_BLEND_STATE.constants, info.constants[0]],
    ['f32', COLOR_BLEND_STATE.constants + 4, info.constants[1]],
    ['f32', COLOR_BLEND_STATE.constants + 8, info.constants[2]],
    ['f32', COLOR_BLEND_STATE.constants + 12, info.constants[3]],
  ])

export const write_dynamic_state = (ptr, info) =>
  write(ptr, DYNAMIC_STATE.size, [
    ['u32', DYNAMIC_STATE.sType, ST.pipelineDynamicStateCreate],
    ['ptr', DYNAMIC_STATE.pNext, null],
    ['u32', DYNAMIC_STATE.flags, 0],
    ['u32', DYNAMIC_STATE.count, info.count],
    ['ptr', DYNAMIC_STATE.states, info.states],
  ])

export const write_graphics_pipeline_create = (ptr, info) =>
  write(ptr, GRAPHICS_PIPELINE_CREATE.size, [
    ['u32', GRAPHICS_PIPELINE_CREATE.sType, ST.graphicsPipelineCreate],
    ['ptr', GRAPHICS_PIPELINE_CREATE.pNext, null],
    ['u32', GRAPHICS_PIPELINE_CREATE.flags, 0],
    ['u32', GRAPHICS_PIPELINE_CREATE.stageCount, info.stageCount],
    ['ptr', GRAPHICS_PIPELINE_CREATE.stages, info.stages],
    ['ptr', GRAPHICS_PIPELINE_CREATE.vertexInput, info.vertexInput],
    ['ptr', GRAPHICS_PIPELINE_CREATE.inputAssembly, info.inputAssembly],
    ['ptr', GRAPHICS_PIPELINE_CREATE.tessellation, null],
    ['ptr', GRAPHICS_PIPELINE_CREATE.viewport, info.viewport],
    ['ptr', GRAPHICS_PIPELINE_CREATE.rasterization, info.rasterization],
    ['ptr', GRAPHICS_PIPELINE_CREATE.multisample, info.multisample],
    ['ptr', GRAPHICS_PIPELINE_CREATE.depthStencil, info.depthStencil ?? null],
    ['ptr', GRAPHICS_PIPELINE_CREATE.colorBlend, info.colorBlend],
    ['ptr', GRAPHICS_PIPELINE_CREATE.dynamic, info.dynamic],
    ['u64', GRAPHICS_PIPELINE_CREATE.layout, info.layout],
    ['u64', GRAPHICS_PIPELINE_CREATE.renderPass, info.renderPass],
    ['u32', GRAPHICS_PIPELINE_CREATE.subpass, 0],
    ['u64', GRAPHICS_PIPELINE_CREATE.basePipeline, 0],
    ['i32', GRAPHICS_PIPELINE_CREATE.basePipelineIndex, -1],
  ])

