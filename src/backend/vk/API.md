# Vulkan renderer API

Everything under `src/backend/vk/` implements this contract. Callers are
`src/backend/compositor.js`, `src/server/core/*`, and `src/ext/render.js`.
No caller touches Vulkan structs or command buffers.

```js
import { create_renderer } from '../backend/vk/renderer.js'

const renderer = await create_renderer(ctx)   // ctx from backend/vulkan.js
renderer.image(width, height)                 // owned VkImage record
renderer.view(image)                          // cached VkImageView
renderer.queue(op)                            // record a draw operation (sync, no GPU work)
await renderer.upload(image, { x, y, width, height, stride, bytes })
await renderer.flush({ wait = true })         // record + submit everything queued
await renderer.readback(image, { x, y, width, height })  // Promise<Uint8Array BGRA>
renderer.destroy()
```

## Image record

```js
{
  handle, memory, view, framebuffer,
  width, height, format,     // VK_FORMAT_B8G8R8A8_UNORM
  layout,                    // tracked by the renderer
  owned: true,
  context,
}
```

Every call to `renderer.image(width, height)` allocates a new owned image.
Callers cache one image per window or pixmap and recreate it on resize.

## Operations

Coordinates are integer pixels, origin top-left. `op` is one of the
expressible PictOps: `'clear' | 'src' | 'dst' | 'over' | 'over_reverse' |
'in' | 'in_reverse' | 'out' | 'out_reverse' | 'atop' | 'atop_reverse' |
'xor' | 'add'`. The `disjoint_` and `conjoint_` variants reduce to these
when the caller guarantees disjoint geometry. `'saturate'` and the advanced
blend modes have no fixed-function mapping and raise an `Error`.

```js
{ kind: 'fill', target, x, y, width, height, color, op = 'src', clip? }

{ kind: 'image', target, image, src: { x, y, width, height },
  dst: { x, y, width, height }, op = 'over', filter = 'nearest',
  color?, mask?, maskSrc?, clip? }

{ kind: 'mask', target, mask, maskSrc, dst, color, op = 'over', clip? }

{ kind: 'copy', target, image, src, dst }

{ kind: 'triangles', target, vertices, op = 'over', clip? }

{ kind: 'upload', image, x, y, width, height, stride, bytes }

{ kind: 'clear', target, color }
```

`clip` is `{ x, y, width, height }` in target pixels; it becomes the scissor.

## Shader contract

One vertex/fragment pair, compiled by `scripts/build-shaders.sh` into
`src/backend/vk/spirv.js`. Push constants:

```glsl
layout(push_constant) uniform Push {
  vec4 dst;       // x, y, width, height in target pixels
  vec4 src;       // x, y, width, height in source pixels
  vec4 color;     // straight RGBA 0..1
  vec4 target;    // target width, height, 0, 0
  vec2 srcSize;   // source width, height in texels
  uint mode;      // 0 solid, 1 texture, 2 mask, 3 texture*mask; bit 2 = mask alpha
  uint linear;    // 0 nearest (texelFetch), 1 linear (texture)
  vec4 maskSrc;   // mask x, y, width, height in mask pixels
  vec2 maskSize;  // mask width, height in texels
} pc;
```

The vertex stage emits a unit quad from `gl_VertexIndex` (6 vertices, no vertex
buffer). `mode & 4` selects the mask coverage channel: off samples `.r` (A8),
on samples `.a` (alpha-authored BGRA). Blend state implements the op in the
premultiplied-alpha RENDER model, so fragment output is premultiplied: solid
constants are multiplied by their alpha, texture sources are already
premultiplied, and mask coverage scales both colour and alpha.

## Flush behaviour

One command buffer: for each distinct target, transition to
`COLOR_ATTACHMENT_OPTIMAL`, begin a render pass with `loadOp = LOAD`, draw the
queued operations in order, end. Uploads run before the render pass. One
`vkQueueSubmit` and one fence wait. Targets are left in
`COLOR_ATTACHMENT_OPTIMAL`; the caller may transition scanout images afterwards.

## Readback

For tests and for the CPU scanout fallback: host-visible staging buffer,
`vkCmdCopyImageToBuffer`, submit, map, copy out BGRA rows, unmap.

## Errors

Every method returns a value or throws an `Error` naming the missing extension
or the VkResult. No silent no-op.
