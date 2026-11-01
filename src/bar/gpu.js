// The shader half of the bar. A WGSL compute pass writes the animated field and
// the gauge arcs straight into a BGRA buffer on the GPU; only the readback copy
// is touched by JS, and the text overlay lands on it afterwards. Same code path
// a server-hosted bar would use once it shares the device.

import { gauge_pitch } from './geometry.js'

const WORKGROUP = 64
const GAUGE_SLOTS = 8
const FLOATS = 6 * 4 + GAUGE_SLOTS * 4
const BYTES = FLOATS * 4
const MAP_READ = 1
const COPY_SRC = 4
const COPY_DST = 8
const UNIFORM = 64
const STORAGE = 128

const SHADER = `
const TAU: f32 = 6.28318530718;
const PI_HALF: f32 = 1.57079632679;

struct Params {
  size: vec4<f32>,
  metrics: vec4<f32>,
  bg: vec4<f32>,
  panel: vec4<f32>,
  accent: vec4<f32>,
  violet: vec4<f32>,
  gauges: array<vec4<f32>, ${GAUGE_SLOTS}>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> pixels: array<u32>;

fn arc(base: vec3<f32>, offset: vec2<f32>, radius: f32, half: f32, color: vec3<f32>, value: f32) -> vec3<f32> {
  let d = length(offset);
  let inner = smoothstep(radius - half - 1.0, radius - half + 1.0, d);
  let outer = 1.0 - smoothstep(radius + half - 1.0, radius + half + 1.0, d);
  let angle = atan2(offset.y, offset.x) + PI_HALF;
  let sweep = fract(angle / TAU);
  let within = step(sweep, value);
  return mix(base, color, inner * outer * within);
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let width = params.size.x;
  let height = params.size.y;
  let time = params.size.z;
  let count = u32(params.size.w);
  let columns = u32(width);
  if (id.x >= columns * u32(height)) { return; }
  let x = f32(id.x % columns);
  let y = f32(id.x / columns);
  let depth = y / max(1.0, height - 1.0);
  var color = mix(params.bg.rgb, params.panel.rgb, 0.2 + depth * 0.6);
  let beam = fract(time * 0.05) * (width + 240.0) - 120.0;
  let dx = x - beam;
  let sigma = max(48.0, width * 0.09);
  let glow = exp(-(dx * dx) / (2.0 * sigma * sigma));
  color = mix(color, params.accent.rgb, glow * 0.16);
  let ripple = (sin(x * 0.02 + time * 1.4 + y * 0.5) + 1.0) * 0.5;
  color = mix(color, params.violet.rgb, ripple * glow * 0.06);
  if ((id.x & 3u) == 0u) { color = color * 0.97; }
  if (y >= height - 1.0) { color = mix(color, params.accent.rgb, 0.55); }
  let pitch = params.metrics.x;
  for (var slot: u32 = 0u; slot < count; slot = slot + 1u) {
    let group = f32(slot / 2u);
    let center = vec2<f32>(width - pitch * group - pitch * 0.5, height * 0.5);
    var radius = height * 0.29;
    var half = height * 0.105;
    if ((slot & 1u) == 1u) { radius = height * 0.17; half = height * 0.021; }
    let gauge = params.gauges[slot];
    color = arc(color, vec2<f32>(x, y) - center, radius, half, gauge.yzw, gauge.x);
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

const write_params = (data, width, height, model, time) => {
  data[0] = width
  data[1] = height
  data[2] = time
  data[3] = Math.min(model.gauges.length, GAUGE_SLOTS)
  data[4] = gauge_pitch(height)
  for (let slot = 0; slot < GAUGE_SLOTS; slot++) {
    const gauge = model.gauges[slot]
    const at = 24 + slot * 4
    if (gauge === undefined) continue
    data[at] = gauge.value
    const [red, green, blue] = normalize(gauge.color)
    data[at + 1] = red
    data[at + 2] = green
    data[at + 3] = blue
  }
}

const write_palette = (data, palette) => {
  const write = (offset, value) => {
    data[offset] = value[0] / 255
    data[offset + 1] = value[1] / 255
    data[offset + 2] = value[2] / 255
    data[offset + 3] = 1
  }
  write(8, palette.bg)
  write(12, palette.panel)
  write(16, palette.accent)
  write(20, palette.violet)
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
  const bindGroup = await device.createBindGroup({
    layout: bindLayout,
    entries: [
      { binding: 0, resource: { buffer: uniforms } },
      { binding: 1, resource: { buffer: output } },
    ],
  })
  const frame = new Uint8Array(bytes)
  const values = new Float32Array(FLOATS)
  write_palette(values, palette)

  const render = async (model, time) => {
    write_params(values, width, height, model, time)
    device.queue.writeBuffer(uniforms, 0, values)
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bindGroup)
    pass.dispatchWorkgroups(Math.ceil((width * height) / WORKGROUP))
    pass.end()
    encoder.copyBufferToBuffer(output, 0, staging, 0, bytes)
    device.queue.submit([encoder.finish()])
    const mapped = await staging.mapAsync(MAP_READ).catch(the_error)
    if (mapped instanceof Error) return frame
    const view = staging.getMappedRange()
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
      device.destroy()
    },
  }
}

export const create_shader_surface = async (options) => {
  if (!shader_available()) return null
  const surface = await build_surface(options).catch(the_error)
  if (surface instanceof Error) {
    console.error(`dominux bar: wgpu unavailable (${surface.message}); using the software field`)
    return null
  }
  return surface
}

export const probe_shader = async () => {
  if (!shader_available()) return { available: false, reason: 'navigator.gpu is not installed' }
  const adapter = await navigator.gpu.requestAdapter().catch(the_null)
  if (adapter === null) return { available: false, reason: 'no Vulkan adapter' }
  return { available: true, info: adapter.info ?? {} }
}
