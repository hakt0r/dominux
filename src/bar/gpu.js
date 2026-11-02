// The shader half of the bar, ported from shaderbar's fragment_140.glsl: a
// five-pixel current bar per row plus a 256-column fading history on the left,
// and circular arc gauges at the right edge. A WGSL compute pass writes BGRA
// straight into a storage buffer; only the readback copy is touched by JS.

import { gauge_pitch } from './geometry.js'
import { HISTORY_ROWS } from './history.js'

const WORKGROUP = 64
const GAUGE_SLOTS = 8
const HISTORY_COLUMNS = 256
const FLOATS = 12 + GAUGE_SLOTS * 4
const BYTES = FLOATS * 4
const MAP_READ = 1
const COPY_SRC = 4
const COPY_DST = 8
const UNIFORM = 64
const STORAGE = 128

const SHADER = `
const TAU: f32 = 6.28318530718;
const BAR_MAX: f32 = 5.0;
const HISTORY_COLUMNS: u32 = ${HISTORY_COLUMNS}u;
const GAUGE_SPACE: u32 = 4u;

struct Params {
  size: vec4<f32>,
  metrics: vec4<f32>,
  bg: vec4<f32>,
  gauges: array<vec4<f32>, ${GAUGE_SLOTS}>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> pixels: array<u32>;
@group(0) @binding(2) var<storage, read> history: array<f32>;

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
  let count = u32(params.size.w);
  let pitch = params.metrics.x;
  let rows = u32(params.metrics.y);
  let head = u32(params.metrics.z);
  let groups = u32(params.metrics.w);
  let columns = u32(width);
  if (id.x >= columns * u32(height)) { return; }
  let x = f32(id.x % columns);
  let y = f32(id.x / columns);
  var color = params.bg.rgb;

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

  if (x >= width - pitch * f32(groups)) {
    let pitch_u = u32(pitch);
    let offset = (u32(width) - u32(x)) % pitch_u;
    if (offset >= GAUGE_SPACE && offset <= pitch_u - GAUGE_SPACE) {
      let index = (u32(width) - u32(x)) / pitch_u * 2u;
      color = circle(color, vec2<f32>(x, y), index, width, height, pitch, count);
      color = circle(color, vec2<f32>(x, y), index + 1u, width, height, pitch, count);
    }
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

const write_params = (data, width, height, model) => {
  const count = Math.min(model.gauges.length, GAUGE_SLOTS)
  data[0] = width
  data[1] = height
  data[3] = count
  data[4] = gauge_pitch(height)
  data[5] = model.history?.rows ?? 0
  data[6] = model.history?.head ?? 0
  data[7] = Math.ceil(count / 2)
  for (let slot = 0; slot < GAUGE_SLOTS; slot++) {
    const gauge = model.gauges[slot]
    const at = 12 + slot * 4
    if (gauge === undefined) continue
    data[at] = gauge.value
    const [red, green, blue] = normalize(gauge.color)
    data[at + 1] = red
    data[at + 2] = green
    data[at + 3] = blue
  }
}

const write_panel = (data, palette) => {
  data[8] = palette.panel[0] / 255
  data[9] = palette.panel[1] / 255
  data[10] = palette.panel[2] / 255
  data[11] = 1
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
  const bindGroup = await device.createBindGroup({
    layout: bindLayout,
    entries: [
      { binding: 0, resource: { buffer: uniforms } },
      { binding: 1, resource: { buffer: output } },
      { binding: 2, resource: { buffer: history } },
    ],
  })
  const frame = new Uint8Array(bytes)
  const values = new Float32Array(FLOATS)
  write_panel(values, palette)

  const render = async (model) => {
    write_params(values, width, height, model)
    device.queue.writeBuffer(uniforms, 0, values)
    if (model.history !== null && model.history !== undefined) device.queue.writeBuffer(history, 0, model.history.data)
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
