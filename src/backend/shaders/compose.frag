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
} pc;

vec4 fetch(sampler2D s, vec2 uv) {
  vec2 size = max(pc.srcSize, vec2(1.0));
  vec2 pixel = pc.src.xy + uv * pc.src.zw;
  if (pc.linear == 0u) {
    ivec2 coord = clamp(ivec2(floor(pixel)), ivec2(0), ivec2(size) - 1);
    return texelFetch(s, coord, 0);
  }
  vec2 normalized = clamp(pixel / size, vec2(0.0), vec2(1.0));
  return texture(s, normalized);
}

void main() {
  if (pc.mode == 0u) {
    out_color = pc.color;
    return;
  }
  if (pc.mode == 1u) {
    out_color = fetch(tex, v_uv);
    return;
  }
  float coverage = fetch(mask_tex, v_uv).r;
  if (pc.mode == 2u) {
    out_color = vec4(pc.color.rgb, pc.color.a * coverage);
    return;
  }
  vec4 sampled = fetch(tex, v_uv);
  out_color = vec4(sampled.rgb, sampled.a * coverage);
}
