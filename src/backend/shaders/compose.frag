#version 450

layout(location = 0) in vec2 v_uv;
layout(location = 0) out vec4 out_color;

layout(set = 0, binding = 0) uniform sampler2D tex;
layout(set = 0, binding = 1) uniform sampler2D mask_tex;

layout(push_constant) uniform Push {
  vec4 dst;
  vec4 src;
  vec4 color;
  vec4 target;
  vec2 srcSize;
  uint mode;
  uint linear;
  vec4 maskSrc;
  vec2 maskSize;
} pc;

vec4 fetch_rect(sampler2D s, vec2 uv, vec4 area, vec2 size) {
  vec2 safe = max(size, vec2(1.0));
  vec2 pixel = area.xy + uv * area.zw;
  if (pc.linear == 0u) {
    ivec2 coord = clamp(ivec2(floor(pixel)), ivec2(0), ivec2(safe) - 1);
    return texelFetch(s, coord, 0);
  }
  vec2 normalized = clamp(pixel / safe, vec2(0.0), vec2(1.0));
  return texture(s, normalized);
}

vec4 fetch(sampler2D s, vec2 uv) {
  return fetch_rect(s, uv, pc.src, pc.srcSize);
}

void main() {
  uint mode = pc.mode & 3u;
  bool alpha_mask = (pc.mode & 4u) != 0u;
  bool opaque = (pc.mode & 8u) != 0u;
  if (mode == 0u) {
    out_color = vec4(pc.color.rgb * pc.color.a, pc.color.a);
    return;
  }
  if (mode == 1u) {
    vec4 sampled = fetch(tex, v_uv);
    if (opaque) sampled.a = 1.0;
    out_color = sampled;
    return;
  }
  vec4 masked = fetch_rect(mask_tex, v_uv, pc.maskSrc, pc.maskSize);
  float coverage = alpha_mask ? masked.a : masked.r;
  if (mode == 2u) {
    out_color = vec4(pc.color.rgb * pc.color.a, pc.color.a) * coverage;
    return;
  }
  vec4 sampled = fetch(tex, v_uv);
  if (opaque) sampled.a = 1.0;
  out_color = sampled * coverage;
}
