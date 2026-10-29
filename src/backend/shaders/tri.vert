#version 450

layout(location = 0) in vec2 in_position;
layout(location = 1) in vec4 in_color;

layout(push_constant) uniform Push {
  vec4 dst;
  vec4 src;
  vec4 color;
  vec4 target;
  vec2 srcSize;
  uint mode;
  uint linear;
} pc;

layout(location = 0) out vec4 v_color;

void main() {
  vec2 ndc = (in_position / pc.target.xy) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_color = in_color;
}
