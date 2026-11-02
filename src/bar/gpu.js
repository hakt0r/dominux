// The bar's renderer. One WGSL compute pass per frame writes every pixel:
// panel, load history, gauge arcs, underline rects, glyphs sampled from the
// CPU-rasterised atlas, and SNI icons. JS only uploads the display list.

import { gauge_pitch } from './geometry.js'
import { HISTORY_ROWS } from './history.js'
import { ATLAS_CELL, ATLAS_COLUMNS, atlas_dimensions } from './atlas.js'

const WORKGROUP = 64
const GAUGE_SLOTS = 8
const HISTORY_COLUMNS = 256
const FLOATS = 20 + GAUGE_SLOTS * 4
const BYTES = FLOATS * 4
const MAP_READ = 1
const COPY_SRC = 4
const COPY_DST = 8
const UNIFORM = 64
const STORAGE = 128
const GLYPH_CAPACITY = 1024
const RECT_CAPACITY = 256
const ICON_CAPACITY = 32
const IMAGE_CAPACITY = 262144
const GLYPH_WORDS = 6
const RECT_WORDS = 6
const ICON_WORDS = 8

const SHADER = `
const TAU: f32 = 6.28318530718;
const BAR_MAX: f32 = 5.0;
const HISTORY_COLUMNS: u32 = ${HISTORY_COLUMNS}u;
const GAUGE_SPACE: u32 = 4u;

struct Params {
  size: vec4<f32>,
  metrics: vec4<f32>,
  bg: vec4<f32>,
  counts: vec4<u32>,
  atlas: vec4<u32>,
  gauges: array<vec4<f32>, ${GAUGE_SLOTS}>,
};

struct Glyph { pos: vec2<u32>, size: vec2<u32>, cell: u32, color: u32 };
struct Rect { pos: vec2<u32>, size: vec2<u32>, color: u32, spare: u32 };
struct Icon { pos: vec2<u32>, size: vec2<u32>, source: vec2<u32>, offset: u32, spare: u32 };

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> pixels: array<u32>;
@group(0) @binding(2) var<storage, read> history: array<f32>;
@group(0) @binding(3) var<storage, read> font_atlas: array<u32>;
@group(0) @binding(4) var<storage, read> glyphs: array<Glyph>;
@group(0) @binding(5) var<storage, read> rects: array<Rect>;
@group(0) @binding(6) var<storage, read> icons: array<Icon>;
@group(0) @binding(7) var<storage, read> images: array<u32>;

fn unpack(color: u32) -> vec3<f32> {
  return vec3<f32>(f32((color >> 16u) & 0xFFu), f32((color >> 8u) & 0xFFu), f32(color & 0xFFu)) / 255.0;
}

fn circle(base: vec3<f32>, p: vec2<f32>, index: u32, width: f32, height: f32, pitch: f32, count: u32) -> vec3<f32> {
  if (index >= count) { return base; }
  let gauge = params.gauges[index];
  let even = (index & 1u) == 0u;
  let radius = height * select(0.17, 0.29, even);
  let half = height * select(0.021, 0.105, even);
  let center = vec2<f32>(width - pitch * f32(index / 2u) - pitch * 0.5, height * 0.5 - 0.5);
  let pos = vec2<f32>(p.x - center.x, center.y - p.y);
  let dist = length(pos);
  let edge0 = radius + half;
  let edge1 = radius - half;
  let blend = 1.2;
  let outside = smoothstep(edge1 - blend, edge1 + blend, dist);
  let inside = smoothstep(edge0 - blend, edge0 + blend, dist);
  var angle = atan2(pos.y, -pos.x) + TAU * 0.25;
  if (angle < 0.0) { angle = angle + TAU; }
  let within = step(angle, gauge.x * TAU);
  return mix(base, gauge.yzw, outside * (1.0 - inside) * within);
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let width = params.size.x;
  let height = params.size.y;
  let columns = u32(width);
  if (id.x >= columns * u32(height)) { return; }
  let px = id.x % columns;
  let py = id.x / columns;
  let x = f32(px);
  let y = f32(py);
  var color = params.bg.rgb;

  let rows = u32(params.metrics.y);
  let head = u32(params.metrics.z);
  if (rows > 0u && x < BAR_MAX + f32(HISTORY_COLUMNS)) {
    var row = u32(y * f32(rows) / height);
    if (row >= rows) { row = rows - 1u; }
    let base = row * HISTORY_COLUMNS;
    if (x < BAR_MAX) {
      let value = history[base + head];
      if (x >= BAR_MAX - BAR_MAX * value) { color = mix(color, vec3<f32>(1.0), value); }
    } else {
      let index = u32(x - BAR_MAX);
      if (index < HISTORY_COLUMNS) {
        let column = (HISTORY_COLUMNS + head - index) % HISTORY_COLUMNS;
        let value = history[base + column];
        let fade = 1.0 - f32(index) / f32(HISTORY_COLUMNS);
        let alpha = value * fade * 0.8;
        let tint = vec3<f32>(clamp(x / f32(HISTORY_COLUMNS), 0.0, 1.0), clamp(y / 24.0, 0.0, 1.0), 1.0);
        color = mix(color, tint, alpha);
      }
    }
  }

  let pitch = params.metrics.x;
  let groups = u32(params.metrics.w);
  let right = params.size.z;
  if (x >= right - pitch * f32(groups)) {
    let pitch_u = u32(pitch);
    let offset = (u32(right) - px) % pitch_u;
    if (px < u32(right) && offset >= GAUGE_SPACE && offset <= pitch_u - GAUGE_SPACE) {
      let index = (u32(right) - px) / pitch_u * 2u;
      color = circle(color, vec2<f32>(x, y), index, right, height, pitch, params.counts.w);
      color = circle(color, vec2<f32>(x, y), index + 1u, right, height, pitch, params.counts.w);
    }
  }

  let rect_count = params.counts.y;
  for (var i = 0u; i < rect_count; i++) {
    let rect = rects[i];
    if (px < rect.pos.x || py < rect.pos.y || px >= rect.pos.x + rect.size.x || py >= rect.pos.y + rect.size.y) { continue; }
    color = unpack(rect.color);
  }

  let cell_size = params.atlas.z;
  let atlas_width = params.atlas.x;
  let atlas_columns = params.atlas.y;
  let glyph_count = params.counts.x;
  for (var i = 0u; i < glyph_count; i++) {
    let glyph = glyphs[i];
    if (px < glyph.pos.x || py < glyph.pos.y || px >= glyph.pos.x + glyph.size.x || py >= glyph.pos.y + glyph.size.y) { continue; }
    let cell = glyph.cell;
    let at_x = (cell % atlas_columns) * cell_size + (px - glyph.pos.x);
    let at_y = (cell / atlas_columns) * cell_size + (py - glyph.pos.y);
    let word = font_atlas[(at_y * atlas_width + at_x) >> 2u];
    let coverage = f32((word >> ((at_x & 3u) * 8u)) & 0xFFu) / 255.0;
    color = mix(color, unpack(glyph.color), coverage);
  }

  let icon_count = params.counts.z;
  for (var i = 0u; i < icon_count; i++) {
    let icon = icons[i];
    if (px < icon.pos.x || py < icon.pos.y || px >= icon.pos.x + icon.size.x || py >= icon.pos.y + icon.size.y) { continue; }
    let source_x = (px - icon.pos.x) * icon.source.x / icon.size.x;
    let source_y = (py - icon.pos.y) * icon.source.y / icon.size.y;
    let texel = images[icon.offset + source_y * icon.source.x + source_x];
    let alpha = f32((texel >> 24u) & 0xFFu) / 255.0;
    let rgb = vec3<f32>(f32(texel & 0xFFu), f32((texel >> 8u) & 0xFFu), f32((texel >> 16u) & 0xFFu)) / 255.0;
    color = mix(color, rgb, alpha);
  }

  let red = u32(clamp(color.r, 0.0, 1.0) * 255.0 + 0.5);
  let green = u32(clamp(color.g, 0.0, 1.0) * 255.0 + 0.5);
  let blue = u32(clamp(color.b, 0.0, 1.0) * 255.0 + 0.5);
  pixels[id.x] = blue | (green << 8u) | (red << 16u) | (255u << 24u);
}
`

const the_null = () => null
const the_error = (error) => error

const normalize = (color) => color.map((channel) => channel / 255)

const write_params = (floats, uints, width, height, model) => {
  const draws = model.draws ?? { glyphs: [], rects: [], icons: [] }
  const gauges = model.gauges ?? []
  const count = Math.min(gauges.length, GAUGE_SLOTS)
  floats[0] = width
  floats[1] = height
  floats[2] = model.gauge_right ?? width
  floats[4] = gauge_pitch(height)
  floats[5] = model.history?.rows ?? 0
  floats[6] = model.history?.head ?? 0
  floats[7] = Math.ceil(count / 2)
  uints[12] = Math.min(draws.glyphs.length, GLYPH_CAPACITY)
  uints[13] = Math.min(draws.rects.length, RECT_CAPACITY)
  uints[14] = Math.min(draws.icons.length, ICON_CAPACITY)
  uints[15] = count
  uints[16] = atlas_dimensions.width
  uints[17] = ATLAS_COLUMNS
  uints[18] = ATLAS_CELL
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

const pack_glyphs = (words, glyphs) => {
  const count = Math.min(glyphs.length, GLYPH_CAPACITY)
  for (let index = 0; index < count; index++) {
    const glyph = glyphs[index]
    const at = index * GLYPH_WORDS
    words[at] = glyph.x
    words[at + 1] = glyph.y
    words[at + 2] = glyph.width
    words[at + 3] = glyph.height
    words[at + 4] = glyph.cell
    words[at + 5] = glyph.color
  }
  return count
}

const pack_rects = (words, rects) => {
  const count = Math.min(rects.length, RECT_CAPACITY)
  for (let index = 0; index < count; index++) {
    const rect = rects[index]
    const at = index * RECT_WORDS
    words[at] = rect.x
    words[at + 1] = rect.y
    words[at + 2] = rect.width
    words[at + 3] = rect.height
    words[at + 4] = rect.color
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

const build_surface = async ({ width, height, palette }) => {
  const adapter = await navigator.gpu.requestAdapter()
  if (adapter === null || adapter === undefined) return null
  const device = await adapter.requestDevice()

  const module = await device.createShaderModule({ code: SHADER })
  const pipeline = await device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } })
  const bindLayout = pipeline.getBindGroupLayout(0)

  const bytes = width * height * 4
  const uniforms = device.createBuffer({ size: BYTES, usage: UNIFORM | COPY_DST })
  const output = device.createBuffer({ size: bytes, usage: STORAGE | COPY_SRC })
  const staging = device.createBuffer({ size: bytes, usage: MAP_READ | COPY_DST })
  const history = device.createBuffer({ size: HISTORY_COLUMNS * HISTORY_ROWS * 4, usage: STORAGE | COPY_DST })
  const atlas = device.createBuffer({ size: atlas_dimensions.bytes, usage: STORAGE | COPY_DST })
  const glyphs = device.createBuffer({ size: GLYPH_CAPACITY * GLYPH_WORDS * 4, usage: STORAGE | COPY_DST })
  const rects = device.createBuffer({ size: RECT_CAPACITY * RECT_WORDS * 4, usage: STORAGE | COPY_DST })
  const icons = device.createBuffer({ size: ICON_CAPACITY * ICON_WORDS * 4, usage: STORAGE | COPY_DST })
  const images = device.createBuffer({ size: IMAGE_CAPACITY * 4, usage: STORAGE | COPY_DST })
  const bindGroup = await device.createBindGroup({
    layout: bindLayout,
    entries: [
      { binding: 0, resource: { buffer: uniforms } },
      { binding: 1, resource: { buffer: output } },
      { binding: 2, resource: { buffer: history } },
      { binding: 3, resource: { buffer: atlas } },
      { binding: 4, resource: { buffer: glyphs } },
      { binding: 5, resource: { buffer: rects } },
      { binding: 6, resource: { buffer: icons } },
      { binding: 7, resource: { buffer: images } },
    ],
  })

  const frame = new Uint8Array(bytes)
  const params = new ArrayBuffer(BYTES)
  const floats = new Float32Array(params)
  const uints = new Uint32Array(params)
  const glyph_words = new Uint32Array(GLYPH_CAPACITY * GLYPH_WORDS)
  const rect_words = new Uint32Array(RECT_CAPACITY * RECT_WORDS)
  const icon_words = new Uint32Array(ICON_CAPACITY * ICON_WORDS)
  const image_words = new Uint32Array(IMAGE_CAPACITY)
  write_panel(floats, palette)
  let atlas_version = -1

  const upload = (model) => {
    write_params(floats, uints, width, height, model)
    const draws = model.draws ?? { glyphs: [], rects: [], icons: [] }
    device.queue.writeBuffer(uniforms, 0, params)
    if (model.history !== null && model.history !== undefined) device.queue.writeBuffer(history, 0, model.history.data)
    if (model.atlas !== undefined && model.atlas.version !== atlas_version) {
      device.queue.writeBuffer(atlas, 0, model.atlas.words)
      atlas_version = model.atlas.version
    }
    device.queue.writeBuffer(glyphs, 0, glyph_words.subarray(0, pack_glyphs(glyph_words, draws.glyphs) * GLYPH_WORDS))
    device.queue.writeBuffer(rects, 0, rect_words.subarray(0, pack_rects(rect_words, draws.rects) * RECT_WORDS))
    const icon_count = pack_icons(icon_words, image_words, draws.icons)
    if (icon_count > 0) {
      device.queue.writeBuffer(icons, 0, icon_words.subarray(0, icon_count * ICON_WORDS))
      device.queue.writeBuffer(images, 0, image_words.subarray(0, IMAGE_CAPACITY))
    }
    return icon_count
  }

  const render = async (model) => {
    upload(model)
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bindGroup)
    pass.dispatchWorkgroups(Math.ceil((width * height) / WORKGROUP))
    pass.end()
    encoder.copyBufferToBuffer(output, 0, staging, 0, bytes)
    device.queue.submit([encoder.finish()])
    const mapped = await staging.mapAsync(MAP_READ).catch(the_error)
    if (mapped instanceof Error) {
      console.error(`dominux bar: wgpu mapAsync failed: ${mapped.message}`)
      return frame
    }
    const view = new Uint8Array(staging.getMappedRange())
    frame.set(view)
    staging.unmap()
    return frame
  }

  return {
    render,
    backend: 'wgpu',
    destroy() {
      staging.destroy()
      output.destroy()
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
