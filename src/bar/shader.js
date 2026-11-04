export const shader_source = ({ workgroup, gauge_slots, history_columns, level_columns }) => `
const TAU: f32 = 6.28318530718;
const BAR_MAX: f32 = 5.0;
const HISTORY_COLUMNS: u32 = ${history_columns}u;
const LEVEL_COLUMNS: u32 = ${level_columns}u;
const GAUGE_SPACE: u32 = 4u;

struct Params {
  size: vec4<f32>,
  metrics: vec4<f32>,
  bg: vec4<f32>,
  counts: vec4<u32>,
  atlas: vec4<u32>,
  gauges: array<vec4<f32>, ${gauge_slots}>,
  view: vec4<f32>,
  audio: vec4<f32>,
  aux: vec4<u32>,
};

struct Glyph { pos: vec2<u32>, size: vec2<u32>, cell: u32, color: u32 };
struct Rect { pos: vec2<u32>, size: vec2<u32>, color: u32, spare: u32 };
struct Icon { pos: vec2<u32>, size: vec2<u32>, source: vec2<u32>, offset: u32, spare: u32 };
struct Ring { pos: vec4<f32>, style: vec4<f32> };

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var bar_target: texture_storage_2d<bgra8unorm, write>;
@group(0) @binding(2) var<storage, read> history: array<f32>;
@group(0) @binding(3) var<storage, read> font_atlas: array<u32>;
@group(0) @binding(4) var<storage, read> glyphs: array<Glyph>;
@group(0) @binding(5) var<storage, read> rects: array<Rect>;
@group(0) @binding(6) var<storage, read> icons: array<Icon>;
@group(0) @binding(7) var<storage, read> images: array<u32>;
@group(0) @binding(8) var<storage, read> rings: array<Ring>;
@group(0) @binding(9) var<storage, read> levels: array<f32>;

fn unpack(color: u32) -> vec3<f32> {
  return vec3<f32>(f32((color >> 16u) & 0xFFu), f32((color >> 8u) & 0xFFu), f32(color & 0xFFu)) / 255.0;
}

fn sample_glyph(base: vec3<f32>, index: u32, px: u32, py: u32, cell_size: u32, atlas_width: u32, atlas_columns: u32) -> vec3<f32> {
  let glyph = glyphs[index];
  if (px < glyph.pos.x || py < glyph.pos.y || px >= glyph.pos.x + glyph.size.x || py >= glyph.pos.y + glyph.size.y) { return base; }
  let cell = glyph.cell;
  let at_x = (cell % atlas_columns) * cell_size + (px - glyph.pos.x);
  let at_y = (cell / atlas_columns) * cell_size + (py - glyph.pos.y);
  let word = font_atlas[(at_y * atlas_width + at_x) >> 2u];
  let coverage = f32((word >> ((at_x & 3u) * 8u)) & 0xFFu) / 255.0;
  return mix(base, unpack(glyph.color), coverage);
}

fn arc(base: vec3<f32>, center: vec2<f32>, point: vec2<f32>, radius: f32, half: f32, amount: f32, tint: vec3<f32>) -> vec3<f32> {
  let pos = vec2<f32>(point.x - center.x, center.y - point.y);
  let dist = length(pos);
  let edge0 = radius + half;
  let edge1 = radius - half;
  let blend = 1.2;
  let outside = smoothstep(edge1 - blend, edge1 + blend, dist);
  let inside = smoothstep(edge0 - blend, edge0 + blend, dist);
  var angle = atan2(pos.y, -pos.x) + TAU * 0.25;
  if (angle < 0.0) { angle = angle + TAU; }
  let within = step(angle, amount * TAU);
  return mix(base, tint, outside * (1.0 - inside) * within);
}

fn circle(base: vec3<f32>, p: vec2<f32>, index: u32, width: f32, height: f32, pitch: f32, count: u32) -> vec3<f32> {
  if (index >= count) { return base; }
  let gauge = params.gauges[index];
  let even = (index & 1u) == 0u;
  let radius = height * select(0.17, 0.29, even);
  let half = height * select(0.021, 0.105, even);
  let center = vec2<f32>(width - pitch * f32(index / 2u) - pitch * 0.5, height * 0.5 - 0.5);
  return arc(base, center, p, radius, half, gauge.x, gauge.yzw);
}

@compute @workgroup_size(${workgroup})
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
  let origin = params.view.x;
  let history_width = u32(params.view.y);
  if (rows > 0u && history_width > 0u && x >= origin && x < origin + BAR_MAX + f32(history_width)) {
    var row = u32(y * f32(rows) / height);
    if (row >= rows) { row = rows - 1u; }
    let base = row * HISTORY_COLUMNS;
    let local = x - origin;
    if (local < BAR_MAX) {
      let value = history[base + head];
      if (local >= BAR_MAX - BAR_MAX * value) { color = mix(color, vec3<f32>(1.0), value); }
    } else {
      let index = u32(local - BAR_MAX);
      if (index < history_width) {
        let column = (HISTORY_COLUMNS + head - index) % HISTORY_COLUMNS;
        let value = history[base + column];
        let fade = 1.0 - f32(index) / f32(history_width);
        let alpha = value * fade * 0.8;
        let tint = vec3<f32>(clamp(local / f32(history_width), 0.0, 1.0), clamp(y / 24.0, 0.0, 1.0), 1.0);
        color = mix(color, tint, alpha);
      }
    }
  }

  let audio = params.audio;
  if (params.aux.z == 1u && audio.z > 0.0 && audio.w > 0.0 && x >= audio.x && x < audio.x + audio.z && y >= audio.y && y < audio.y + audio.w) {
    let half_width = audio.z * 0.5;
    let local_x = x - audio.x;
    var side = 0u;
    var channel_x = local_x;
    if (local_x >= half_width) { side = 1u; channel_x = local_x - half_width; }
    var row = u32((y - audio.y) * 2.0 / audio.w);
    if (row > 1u) { row = 1u; }
    var column = u32(channel_x / half_width * f32(LEVEL_COLUMNS));
    if (column >= LEVEL_COLUMNS) { column = LEVEL_COLUMNS - 1u; }
    let age = LEVEL_COLUMNS - 1u - column;
    let ring = (LEVEL_COLUMNS + params.aux.y - age) % LEVEL_COLUMNS;
    let value = levels[(side * 2u + row) * LEVEL_COLUMNS + ring];
    let fade = 1.0 - f32(age) / f32(LEVEL_COLUMNS);
    let alpha = value * fade * 0.7;
    let tint = vec3<f32>(clamp(local_x / audio.z, 0.0, 1.0), clamp((y - audio.y) / audio.w, 0.0, 1.0), 1.0);
    color = mix(color, tint, alpha);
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

  let ring_total = params.aux.x;
  for (var r = 0u; r < ring_total; r++) {
    let ring = rings[r];
    color = arc(color, ring.pos.xy, vec2<f32>(x, y), ring.pos.z, ring.pos.w, ring.style.w, ring.style.rgb);
  }

  let rect_count = params.counts.y;
  let rect_split = params.atlas.w;
  for (var i = 0u; i < rect_split; i++) {
    let rect = rects[i];
    if (px < rect.pos.x || py < rect.pos.y || px >= rect.pos.x + rect.size.x || py >= rect.pos.y + rect.size.y) { continue; }
    color = unpack(rect.color);
  }

  let cell_size = params.atlas.z;
  let atlas_width = params.atlas.x;
  let atlas_columns = params.atlas.y;
  let glyph_count = params.counts.x;
  let glyph_split = u32(params.size.w);
  for (var i = 0u; i < glyph_split; i++) {
    color = sample_glyph(color, i, px, py, cell_size, atlas_width, atlas_columns);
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

  for (var i = rect_split; i < rect_count; i++) {
    let rect = rects[i];
    if (px < rect.pos.x || py < rect.pos.y || px >= rect.pos.x + rect.size.x || py >= rect.pos.y + rect.size.y) { continue; }
    color = unpack(rect.color);
  }

  for (var i = glyph_split; i < glyph_count; i++) {
    color = sample_glyph(color, i, px, py, cell_size, atlas_width, atlas_columns);
  }

  let rgb = clamp(color, vec3<f32>(0.0), vec3<f32>(1.0));
  textureStore(bar_target, vec2<i32>(i32(px), i32(py)), vec4<f32>(rgb, 1.0));
}
`
