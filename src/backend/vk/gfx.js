import { ST, write, write_layout } from '../vkbase.js'
export const SHADER_MODULE_CREATE = Object.freeze({ size: 40, sType: 0, pNext: 8, flags: 16, codeSize: 24, code: 32 })
export const PIPELINE_SHADER_STAGE = Object.freeze({
  size: 48,
  sType: 0,
  pNext: 8,
  flags: 16,
  stage: 20,
  module: 24,
  name: 32,
  spec: 40,
})
export const VERTEX_BINDING = Object.freeze({ size: 12, binding: 0, stride: 4, rate: 8 })
export const VERTEX_ATTRIBUTE = Object.freeze({ size: 16, location: 0, binding: 4, format: 8, offset: 12 })
export const VERTEX_INPUT_STATE = Object.freeze({
  size: 48,
  sType: 0,
  pNext: 8,
  flags: 16,
  bindingCount: 20,
  bindings: 24,
  attributeCount: 32,
  attributes: 40,
})
export const INPUT_ASSEMBLY_STATE = Object.freeze({
  size: 32,
  sType: 0,
  pNext: 8,
  flags: 16,
  topology: 20,
  restart: 24,
})
export const VIEWPORT_STATE = Object.freeze({
  size: 48,
  sType: 0,
  pNext: 8,
  flags: 16,
  viewportCount: 20,
  viewports: 24,
  scissorCount: 32,
  scissors: 40,
})
export const RASTERIZATION_STATE = Object.freeze({
  size: 64,
  sType: 0,
  pNext: 8,
  flags: 16,
  depthClamp: 20,
  discard: 24,
  polygon: 28,
  cull: 32,
  frontFace: 36,
  depthBias: 40,
  biasConstant: 44,
  biasClamp: 48,
  biasSlope: 52,
  lineWidth: 56,
})
export const MULTISAMPLE_STATE = Object.freeze({
  size: 48,
  sType: 0,
  pNext: 8,
  flags: 16,
  samples: 20,
  sampleShading: 24,
  minSampleShading: 28,
  sampleMask: 32,
  alphaToCoverage: 40,
  alphaToOne: 44,
})
export const COLOR_BLEND_ATTACHMENT = Object.freeze({
  size: 32,
  blendEnable: 0,
  srcColor: 4,
  dstColor: 8,
  colorOp: 12,
  srcAlpha: 16,
  dstAlpha: 20,
  alphaOp: 24,
  writeMask: 28,
})
export const COLOR_BLEND_STATE = Object.freeze({
  size: 56,
  sType: 0,
  pNext: 8,
  flags: 16,
  logicEnable: 20,
  logicOp: 24,
  attachmentCount: 28,
  attachments: 32,
  constants: 40,
})
export const DYNAMIC_STATE = Object.freeze({ size: 32, sType: 0, pNext: 8, flags: 16, count: 20, states: 24 })
export const GRAPHICS_PIPELINE_CREATE = Object.freeze({
  size: 144,
  sType: 0,
  pNext: 8,
  flags: 16,
  stageCount: 20,
  stages: 24,
  vertexInput: 32,
  inputAssembly: 40,
  tessellation: 48,
  viewport: 56,
  rasterization: 64,
  multisample: 72,
  depthStencil: 80,
  colorBlend: 88,
  dynamic: 96,
  layout: 104,
  renderPass: 112,
  subpass: 120,
  basePipeline: 128,
  basePipelineIndex: 136,
})
export const write_shader_module_create = (ptr, info) =>
  write_layout(ptr, SHADER_MODULE_CREATE, [
    ['u32', 'sType', ST.shaderModuleCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u64', 'codeSize', info.codeSize],
    ['ptr', 'code', info.code],
  ])
export const write_vertex_binding = (ptr, info) =>
  write_layout(ptr, VERTEX_BINDING, [
    ['u32', 'binding', info.binding],
    ['u32', 'stride', info.stride],
    ['u32', 'rate', info.rate],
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
  write_layout(ptr, VERTEX_INPUT_STATE, [
    ['u32', 'sType', ST.pipelineVertexInputStateCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u32', 'bindingCount', info.bindingCount],
    ['ptr', 'bindings', info.bindings],
    ['u32', 'attributeCount', info.attributeCount],
    ['ptr', 'attributes', info.attributes],
  ])
export const write_input_assembly_state = (ptr, info) =>
  write_layout(ptr, INPUT_ASSEMBLY_STATE, [
    ['u32', 'sType', ST.pipelineInputAssemblyStateCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u32', 'topology', info.topology],
    ['u32', 'restart', 0],
  ])
export const write_viewport_state = (ptr, info) =>
  write_layout(ptr, VIEWPORT_STATE, [
    ['u32', 'sType', ST.pipelineViewportStateCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u32', 'viewportCount', 1],
    ['ptr', 'viewports', info.viewports ?? null],
    ['u32', 'scissorCount', 1],
    ['ptr', 'scissors', info.scissors ?? null],
  ])
export const write_rasterization_state = (ptr, info) =>
  write_layout(ptr, RASTERIZATION_STATE, [
    ['u32', 'sType', ST.pipelineRasterizationStateCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u32', 'depthClamp', 0],
    ['u32', 'discard', 0],
    ['u32', 'polygon', info.polygon],
    ['u32', 'cull', info.cull],
    ['u32', 'frontFace', info.frontFace],
    ['u32', 'depthBias', 0],
    ['f32', 'biasConstant', 0],
    ['f32', 'biasClamp', 0],
    ['f32', 'biasSlope', 0],
    ['f32', 'lineWidth', 1],
  ])
export const write_multisample_state = (ptr, info) =>
  write_layout(ptr, MULTISAMPLE_STATE, [
    ['u32', 'sType', ST.pipelineMultisampleStateCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u32', 'samples', info.samples],
    ['u32', 'sampleShading', 0],
    ['f32', 'minSampleShading', 0],
    ['ptr', 'sampleMask', info.sampleMask ?? null],
    ['u32', 'alphaToCoverage', 0],
    ['u32', 'alphaToOne', 0],
  ])
export const write_color_blend_attachment = (ptr, factors) =>
  write_layout(ptr, COLOR_BLEND_ATTACHMENT, [
    ['u32', 'blendEnable', 1],
    ['u32', 'srcColor', factors.srcColor],
    ['u32', 'dstColor', factors.dstColor],
    ['u32', 'colorOp', 0],
    ['u32', 'srcAlpha', factors.srcAlpha],
    ['u32', 'dstAlpha', factors.dstAlpha],
    ['u32', 'alphaOp', 0],
    ['u32', 'writeMask', factors.writeMask],
  ])
export const write_color_blend_state = (ptr, info) =>
  write_layout(ptr, COLOR_BLEND_STATE, [
    ['u32', 'sType', ST.pipelineColorBlendStateCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u32', 'logicEnable', 0],
    ['u32', 'logicOp', 0],
    ['u32', 'attachmentCount', info.attachmentCount],
    ['ptr', 'attachments', info.attachments],
    ['f32', 'constants', info.constants[0]],
    ['f32', COLOR_BLEND_STATE.constants + 4, info.constants[1]],
    ['f32', COLOR_BLEND_STATE.constants + 8, info.constants[2]],
    ['f32', COLOR_BLEND_STATE.constants + 12, info.constants[3]],
  ])
export const write_dynamic_state = (ptr, info) =>
  write_layout(ptr, DYNAMIC_STATE, [
    ['u32', 'sType', ST.pipelineDynamicStateCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u32', 'count', info.count],
    ['ptr', 'states', info.states],
  ])
export const write_graphics_pipeline_create = (ptr, info) =>
  write_layout(ptr, GRAPHICS_PIPELINE_CREATE, [
    ['u32', 'sType', ST.graphicsPipelineCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
    ['u32', 'stageCount', info.stageCount],
    ['ptr', 'stages', info.stages],
    ['ptr', 'vertexInput', info.vertexInput],
    ['ptr', 'inputAssembly', info.inputAssembly],
    ['ptr', 'tessellation', null],
    ['ptr', 'viewport', info.viewport],
    ['ptr', 'rasterization', info.rasterization],
    ['ptr', 'multisample', info.multisample],
    ['ptr', 'depthStencil', info.depthStencil ?? null],
    ['ptr', 'colorBlend', info.colorBlend],
    ['ptr', 'dynamic', info.dynamic],
    ['u64', 'layout', info.layout],
    ['u64', 'renderPass', info.renderPass],
    ['u32', 'subpass', 0],
    ['u64', 'basePipeline', 0],
    ['i32', 'basePipelineIndex', -1],
  ])
