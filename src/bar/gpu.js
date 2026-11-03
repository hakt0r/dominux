// The bar's renderer. One WGSL compute pass per frame writes every pixel:
// panel, load history, gauge arcs, underline rects, glyphs sampled from the
// CPU-rasterised atlas, and SNI icons. JS only uploads the display list; the
// resulting bgra8unorm texture is exported as a dma-buf, never read back.

import { gauge_pitch } from './geometry.js'
import { HISTORY_ROWS } from './history.js'
import { ATLAS_CELL, ATLAS_COLUMNS, atlas_dimensions } from './atlas.js'
import { shader_source } from './shader.js'
import { load_shim } from '../backend/shim.js'

const WORKGROUP = 64
const GAUGE_SLOTS = 8
const HISTORY_COLUMNS = 256
const FLOATS = 20 + GAUGE_SLOTS * 4
const BYTES = FLOATS * 4
const COPY_SRC = 4
const COPY_DST = 8
const TEXTURE_STORAGE = 8
const UNIFORM = 64
const STORAGE = 128
const GLYPH_CAPACITY = 1024
const RECT_CAPACITY = 256
const ICON_CAPACITY = 32
const IMAGE_CAPACITY = 262144
const GLYPH_WORDS = 6
const RECT_WORDS = 6
const ICON_WORDS = 8
const FORMAT = 'bgra8unorm'

const SHADER = shader_source({ workgroup: WORKGROUP, gauge_slots: GAUGE_SLOTS, history_columns: HISTORY_COLUMNS })

const EMPTY_DRAWS = Object.freeze({ glyphs: [], rects: [], icons: [], overlay_rects: [], overlay_glyphs: [] })
const the_null = () => null
const the_error = (error) => error

const normalize = (color) => color.map((channel) => channel / 255)

const write_params = (floats, uints, width, height, model) => {
  const draws = model.draws ?? EMPTY_DRAWS
  const gauges = model.gauges ?? []
  const count = Math.min(gauges.length, GAUGE_SLOTS)
  const glyphs = draws.glyphs ?? []
  const rects = draws.rects ?? []
  const overlay_glyphs = draws.overlay_glyphs ?? []
  const overlay_rects = draws.overlay_rects ?? []
  floats[0] = width
  floats[1] = height
  floats[2] = model.gauge_right ?? width
  floats[3] = Math.min(glyphs.length, GLYPH_CAPACITY)
  floats[4] = gauge_pitch(height)
  floats[5] = model.history?.rows ?? 0
  floats[6] = model.history?.head ?? 0
  floats[7] = Math.ceil(count / 2)
  uints[12] = Math.min(glyphs.length + overlay_glyphs.length, GLYPH_CAPACITY)
  uints[13] = Math.min(rects.length + overlay_rects.length, RECT_CAPACITY)
  uints[14] = Math.min((draws.icons ?? []).length, ICON_CAPACITY)
  uints[15] = count
  uints[16] = atlas_dimensions.width
  uints[17] = ATLAS_COLUMNS
  uints[18] = ATLAS_CELL
  uints[19] = Math.min(rects.length, RECT_CAPACITY)
  for (let slot = 0; slot < count; slot++) {
    const at = 20 + slot * 4
    floats[at] = gauges[slot].value
    const [red, green, blue] = normalize(gauges[slot].color)
    floats[at + 1] = red
    floats[at + 2] = green
    floats[at + 3] = blue
  }
}

const write_panel = (floats, palette) => {
  floats[8] = palette.panel[0] / 255
  floats[9] = palette.panel[1] / 255
  floats[10] = palette.panel[2] / 255
  floats[11] = 1
}

const pack_glyphs = (words, glyphs, offset = 0) => {
  let count = 0
  for (const glyph of glyphs) {
    if (offset + count >= GLYPH_CAPACITY) break
    const at = (offset + count) * GLYPH_WORDS
    words[at] = glyph.x
    words[at + 1] = glyph.y
    words[at + 2] = glyph.width
    words[at + 3] = glyph.height
    words[at + 4] = glyph.cell
    words[at + 5] = glyph.color
    count += 1
  }
  return count
}

const pack_rects = (words, rects, offset = 0) => {
  let count = 0
  for (const rect of rects) {
    if (offset + count >= RECT_CAPACITY) break
    const at = (offset + count) * RECT_WORDS
    words[at] = rect.x
    words[at + 1] = rect.y
    words[at + 2] = rect.width
    words[at + 3] = rect.height
    words[at + 4] = rect.color
    count += 1
  }
  return count
}

const pack_icon = (words, images, icon, index, offset) => {
  const at = index * ICON_WORDS
  words[at] = icon.x
  words[at + 1] = icon.y
  words[at + 2] = icon.width
  words[at + 3] = icon.height
  words[at + 4] = icon.source_width
  words[at + 5] = icon.source_height
  words[at + 6] = offset
  const rgba = icon.rgba
  const pixels = icon.source_width * icon.source_height
  for (let pixel = 0; pixel < pixels; pixel++) {
    const from = pixel * 4
    images[offset + pixel] = rgba[from] | (rgba[from + 1] << 8) | (rgba[from + 2] << 16) | (rgba[from + 3] << 24)
  }
  return pixels
}

const pack_icons = (words, images, icons) => {
  let count = 0
  let offset = 0
  for (const icon of icons) {
    if (count >= ICON_CAPACITY) break
    const pixels = (icon.source_width ?? 0) * (icon.source_height ?? 0)
    if (pixels <= 0 || offset + pixels > IMAGE_CAPACITY) continue
    offset += pack_icon(words, images, icon, count, offset)
    count += 1
  }
  return count
}

const shader_available = () =>
  typeof navigator !== 'undefined' && navigator.gpu !== undefined && navigator.gpu !== null

const create_target = (device, width, height) => {
  const texture = device.createTexture({
    size: { width, height },
    format: FORMAT,
    usage: TEXTURE_STORAGE | COPY_SRC,
  })
  return { texture, view: texture.createView() }
}

const build_surface = async ({ width, height, palette }) => {
  const adapter = await navigator.gpu.requestAdapter()
  if (adapter === null || adapter === undefined) return null
  const device = await adapter.requestDevice()

  const module = await device.createShaderModule({ code: SHADER })
  const pipeline = await device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } })
  const bindLayout = pipeline.getBindGroupLayout(0)

  const size = { width, height }
  const targets = [create_target(device, width, height), create_target(device, width, height)]
  const uniforms = device.createBuffer({ size: BYTES, usage: UNIFORM | COPY_DST })
  const history = device.createBuffer({ size: HISTORY_COLUMNS * HISTORY_ROWS * 4, usage: STORAGE | COPY_DST })
  const atlas = device.createBuffer({ size: atlas_dimensions.bytes, usage: STORAGE | COPY_DST })
  const glyphs = device.createBuffer({ size: GLYPH_CAPACITY * GLYPH_WORDS * 4, usage: STORAGE | COPY_DST })
  const rects = device.createBuffer({ size: RECT_CAPACITY * RECT_WORDS * 4, usage: STORAGE | COPY_DST })
  const icons = device.createBuffer({ size: ICON_CAPACITY * ICON_WORDS * 4, usage: STORAGE | COPY_DST })
  const images = device.createBuffer({ size: IMAGE_CAPACITY * 4, usage: STORAGE | COPY_DST })

  const bind_group = (slot) => device.createBindGroup({
    layout: bindLayout,
    entries: [
      { binding: 0, resource: { buffer: uniforms } },
      { binding: 1, resource: targets[slot].view },
      { binding: 2, resource: { buffer: history } },
      { binding: 3, resource: { buffer: atlas } },
      { binding: 4, resource: { buffer: glyphs } },
      { binding: 5, resource: { buffer: rects } },
      { binding: 6, resource: { buffer: icons } },
      { binding: 7, resource: { buffer: images } },
    ],
  })
  const bindGroups = [bind_group(0), bind_group(1)]

  const params = new ArrayBuffer(BYTES)
  const floats = new Float32Array(params)
  const uints = new Uint32Array(params)
  const glyph_words = new Uint32Array(GLYPH_CAPACITY * GLYPH_WORDS)
  const rect_words = new Uint32Array(RECT_CAPACITY * RECT_WORDS)
  const icon_words = new Uint32Array(ICON_CAPACITY * ICON_WORDS)
  const image_words = new Uint32Array(IMAGE_CAPACITY)
  write_panel(floats, palette)
  let atlas_version = -1
  const exported = [null, null]
  const shim = await load_shim().catch(the_null)
  const close_fd = (fd) => (shim === null ? null : shim.close(fd).catch(the_error))
  let controller = { begin: async () => 0 }

  const upload = (model) => {
    write_params(floats, uints, size.width, size.height, model)
    const draws = model.draws ?? EMPTY_DRAWS
    device.queue.writeBuffer(uniforms, 0, params)
    if (model.history !== null && model.history !== undefined) device.queue.writeBuffer(history, 0, model.history.data)
    if (model.atlas !== undefined && model.atlas.version !== atlas_version) {
      device.queue.writeBuffer(atlas, 0, model.atlas.words)
      atlas_version = model.atlas.version
    }
    const normal_glyphs = pack_glyphs(glyph_words, draws.glyphs ?? [])
    const overlay_glyphs = pack_glyphs(glyph_words, draws.overlay_glyphs ?? [], normal_glyphs)
    device.queue.writeBuffer(glyphs, 0, glyph_words.subarray(0, (normal_glyphs + overlay_glyphs) * GLYPH_WORDS))
    const normal_rects = pack_rects(rect_words, draws.rects ?? [])
    const overlay_rects = pack_rects(rect_words, draws.overlay_rects ?? [], normal_rects)
    device.queue.writeBuffer(rects, 0, rect_words.subarray(0, (normal_rects + overlay_rects) * RECT_WORDS))
    const icon_count = pack_icons(icon_words, image_words, draws.icons)
    if (icon_count > 0) {
      device.queue.writeBuffer(icons, 0, icon_words.subarray(0, icon_count * ICON_WORDS))
      device.queue.writeBuffer(images, 0, image_words.subarray(0, IMAGE_CAPACITY))
    }
    return icon_count
  }

  const render = async (model) => {
    const slot = await controller.begin()
    upload(model)
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bindGroups[slot])
    pass.dispatchWorkgroups(Math.ceil((size.width * size.height) / WORKGROUP))
    pass.end()
    device.queue.submit([encoder.finish()])
    const done = await device.queue.onSubmittedWorkDone().catch(the_error)
    if (done instanceof Error) {
      console.error(`dominux bar: wgpu submit failed: ${done.message}`)
      return false
    }
    return true
  }

  const export_target = async (slot) => {
    if (exported[slot] !== null) return exported[slot]
    const done = await device.queue.onSubmittedWorkDone().catch(the_error)
    if (done instanceof Error) return done
    const result = await Promise.resolve().then(() => targets[slot].texture.exportDmabuf()).catch(the_error)
    if (result instanceof Error) return result
    exported[slot] = {
      fd: result.fd,
      width: size.width,
      height: size.height,
      stride: Number(result.stride),
      format: result.format,
      top: 0,
    }
    return exported[slot]
  }

  const resize = (nextWidth, nextHeight) => {
    if (nextWidth === size.width && nextHeight === size.height) return null
    for (let slot = 0; slot < 2; slot++) {
      targets[slot].texture.destroy()
      if (exported[slot] !== null) close_fd(exported[slot].fd)
      exported[slot] = null
    }
    size.width = nextWidth
    size.height = nextHeight
    for (let slot = 0; slot < 2; slot++) targets[slot] = create_target(device, nextWidth, nextHeight)
    for (let slot = 0; slot < 2; slot++) bindGroups[slot] = bind_group(slot)
    return null
  }

  return {
    render,
    export: export_target,
    bind_ring: (ring) => {
      controller = ring
      return null
    },
    resize,
    get width() {
      return size.width
    },
    get height() {
      return size.height
    },
    backend: 'wgpu',
    destroy() {
      for (let slot = 0; slot < 2; slot++) {
        targets[slot].texture.destroy()
        if (exported[slot] !== null) close_fd(exported[slot].fd)
        exported[slot] = null
      }
      uniforms.destroy()
      history.destroy()
      atlas.destroy()
      glyphs.destroy()
      rects.destroy()
      icons.destroy()
      images.destroy()
      device.destroy()
    },
  }
}

export const create_shader_surface = async (options) => {
  if (!shader_available()) return new Error('navigator.gpu is not installed; the runtime needs the gpu feature')
  const surface = await build_surface(options).catch(the_error)
  if (surface instanceof Error) return new Error(`wgpu unavailable (${surface.message})`)
  if (surface === null) return new Error('wgpu unavailable (no Vulkan adapter)')
  return surface
}

export const probe_shader = async () => {
  if (!shader_available()) return { available: false, reason: 'navigator.gpu is not installed' }
  const adapter = await navigator.gpu.requestAdapter().catch(the_null)
  if (adapter === null) return { available: false, reason: 'no Vulkan adapter' }
  return { available: true, info: adapter.info ?? {} }
}
