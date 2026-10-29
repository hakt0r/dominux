// consts — Vulkan enumerants and the renderer's small vocabulary.

export const RESULT_SUCCESS = 0

export const FORMAT_B8G8R8A8_UNORM = 44
export const FORMAT_R8G8B8A8_UNORM = 37
export const FORMAT_R8_UNORM = 9

export const USAGE_TRANSFER_SRC = 0x1
export const USAGE_TRANSFER_DST = 0x2
export const USAGE_SAMPLED = 0x4
export const USAGE_COLOR_ATTACHMENT = 0x10
export const USAGE_VERTEX_BUFFER = 0x80

export const IMAGE_TILING_OPTIMAL = 0
export const IMAGE_TYPE_2D = 1
export const SHARING_EXCLUSIVE = 0

export const LAYOUT_UNDEFINED = 0
export const LAYOUT_GENERAL = 1
export const LAYOUT_COLOR_ATTACHMENT_OPTIMAL = 2
export const LAYOUT_SHADER_READ_ONLY_OPTIMAL = 5
export const LAYOUT_TRANSFER_SRC_OPTIMAL = 6
export const LAYOUT_TRANSFER_DST_OPTIMAL = 7

export const STAGE_TOP_OF_PIPE = 0x1
export const STAGE_VERTEX_SHADER = 0x8
export const STAGE_FRAGMENT_SHADER = 0x10
export const STAGE_COLOR_ATTACHMENT_OUTPUT = 0x400
export const STAGE_TRANSFER = 0x1000
export const STAGE_VERTEX_FRAGMENT = 0x11

export const ACCESS_SHADER_READ = 0x20
export const ACCESS_COLOR_ATTACHMENT_READ = 0x80
export const ACCESS_COLOR_ATTACHMENT_WRITE = 0x100
export const ACCESS_TRANSFER_READ = 0x800
export const ACCESS_TRANSFER_WRITE = 0x1000

export const MEMORY_DEVICE_LOCAL = 0x1
export const MEMORY_HOST_VISIBLE = 0x2
export const MEMORY_HOST_COHERENT = 0x4

export const ASPECT_COLOR = 0x1
export const VIEW_TYPE_2D = 1
export const SAMPLE_COUNT_1 = 1

export const BIND_POINT_GRAPHICS = 0
export const TOPOLOGY_TRIANGLE_LIST = 3
export const VERTEX_RATE_VERTEX = 0
export const POLYGON_FILL = 0
export const CULL_NONE = 0
export const FRONT_FACE_CW = 1

export const DYNAMIC_VIEWPORT = 0
export const DYNAMIC_SCISSOR = 1

export const LOAD_OP_LOAD = 0
export const LOAD_OP_CLEAR = 1
export const STORE_OP_STORE = 0

export const FILTER_NEAREST = 0
export const FILTER_LINEAR = 1
export const MIPMAP_NEAREST = 0
export const ADDRESS_CLAMP_TO_EDGE = 2
export const BORDER_FLOAT_OPAQUE_WHITE = 4

export const DESCRIPTOR_COMBINED_IMAGE_SAMPLER = 1
export const COLOR_WRITE_ALL = 0xf
export const BLEND_OP_ADD = 0

export const BLEND_ZERO = 0
export const BLEND_ONE = 1
export const BLEND_SRC_ALPHA = 6
export const BLEND_ONE_MINUS_SRC_ALPHA = 7
export const BLEND_DST_ALPHA = 8
export const BLEND_ONE_MINUS_DST_ALPHA = 9

export const MASK_RED = 0
export const MASK_ALPHA = 4

export const FORMAT_R32G32_SFLOAT = 103
export const FORMAT_R32G32B32A32_SFLOAT = 109

export const SHADER_STAGE_VERTEX = 0x1
export const SHADER_STAGE_FRAGMENT = 0x10

export const SUBPASS_EXTERNAL = 0xffffffff
export const WHOLE_SIZE = 0xffffffffffffffffn

export const PUSH_CONSTANT_SIZE = 112
export const TRIANGLE_STRIDE = 24

const blend = (srcColor, dstColor, writeMask = COLOR_WRITE_ALL) => Object.freeze({
  srcColor, dstColor, srcAlpha: srcColor, dstAlpha: dstColor, writeMask,
})

export const BLENDS = Object.freeze({
  clear: blend(BLEND_ZERO, BLEND_ZERO),
  src: blend(BLEND_ONE, BLEND_ZERO),
  dst: blend(BLEND_ZERO, BLEND_ONE),
  over: blend(BLEND_ONE, BLEND_ONE_MINUS_SRC_ALPHA),
  over_reverse: blend(BLEND_ONE_MINUS_DST_ALPHA, BLEND_ONE),
  in: blend(BLEND_DST_ALPHA, BLEND_ZERO),
  in_reverse: blend(BLEND_ZERO, BLEND_SRC_ALPHA),
  out: blend(BLEND_ONE_MINUS_DST_ALPHA, BLEND_ZERO),
  out_reverse: blend(BLEND_ZERO, BLEND_ONE_MINUS_SRC_ALPHA),
  atop: blend(BLEND_DST_ALPHA, BLEND_ONE_MINUS_SRC_ALPHA),
  atop_reverse: blend(BLEND_ONE_MINUS_DST_ALPHA, BLEND_SRC_ALPHA),
  xor: blend(BLEND_ONE_MINUS_DST_ALPHA, BLEND_ONE_MINUS_SRC_ALPHA),
  add: blend(BLEND_ONE, BLEND_ONE),
})

export const mask_channel = (format) => (format === FORMAT_R8_UNORM ? MASK_RED : MASK_ALPHA)

export const BYTES_PER_PIXEL = Object.freeze({
  [FORMAT_B8G8R8A8_UNORM]: 4,
  [FORMAT_R8G8B8A8_UNORM]: 4,
  [FORMAT_R8_UNORM]: 1,
})
