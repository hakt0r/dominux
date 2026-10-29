#version 450

layout(push_constant) uniform Push {
  vec4 dst;
  vec4 src;
  vec4 color;
  vec4 target;
  vec2 srcSize;
  uint mode;
  uint linear;
} pc;

layout(location = 0) out vec2 v_uv;

const vec2 CORNERS[6] = vec2[6](
  vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0),
  vec2(0.0, 1.0), vec2(1.0, 0.0), vec2(1.0, 1.0)
);

void main() {
  vec2 corner = CORNERS[gl_VertexIndex];
  v_uv = corner;
  vec2 pixel = pc.dst.xy + corner * pc.dst.zw;
  vec2 ndc = (pixel / pc.target.xy) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
