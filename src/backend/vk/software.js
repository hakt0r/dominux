const BPP = 4, FULL = 255, RGBA_FORMAT = 44, A8_FORMAT = 9
const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
const channel = (value) => clamp(Math.round((value ?? 0) * FULL), 0, FULL)
const premultiplied = (color) => {
  const alpha = channel(color?.a ?? 1)
  return {
    r: (channel(color?.r ?? 0) * alpha) / FULL,
    g: (channel(color?.g ?? 0) * alpha) / FULL,
    b: (channel(color?.b ?? 0) * alpha) / FULL,
    a: alpha,
  }
}
const blend = (dst, source, op) => {
  const sa = source.a / FULL
  const da = dst.a / FULL
  const mix = (src, dstValue, srcFactor, dstFactor) => clamp(src * srcFactor + dstValue * dstFactor, 0, FULL)
  switch (op) {
    case 'clear':
      return { r: 0, g: 0, b: 0, a: 0 }
    case 'dst':
      return dst
    case 'over':
      return {
        r: mix(source.r, dst.r, 1, 1 - sa),
        g: mix(source.g, dst.g, 1, 1 - sa),
        b: mix(source.b, dst.b, 1, 1 - sa),
        a: mix(source.a, dst.a, 1, 1 - sa),
      }
    case 'over_reverse':
      return {
        r: mix(dst.r, source.r, 1, 1 - da),
        g: mix(dst.g, source.g, 1, 1 - da),
        b: mix(dst.b, source.b, 1, 1 - da),
        a: mix(dst.a, source.a, 1, 1 - da),
      }
    case 'in':
      return { r: source.r * da, g: source.g * da, b: source.b * da, a: source.a * da }
    case 'in_reverse':
      return { r: dst.r * sa, g: dst.g * sa, b: dst.b * sa, a: dst.a * sa }
    case 'out':
      return { r: source.r * (1 - da), g: source.g * (1 - da), b: source.b * (1 - da), a: source.a * (1 - da) }
    case 'out_reverse':
      return { r: dst.r * (1 - sa), g: dst.g * (1 - sa), b: dst.b * (1 - sa), a: dst.a * (1 - sa) }
    case 'atop':
      return {
        r: mix(source.r, dst.r, da, 1 - sa),
        g: mix(source.g, dst.g, da, 1 - sa),
        b: mix(source.b, dst.b, da, 1 - sa),
        a: mix(source.a, dst.a, da, 1 - sa),
      }
    case 'atop_reverse':
      return {
        r: mix(dst.r, source.r, sa, 1 - da),
        g: mix(dst.g, source.g, sa, 1 - da),
        b: mix(dst.b, source.b, sa, 1 - da),
        a: mix(dst.a, source.a, sa, 1 - da),
      }
    case 'xor':
      return {
        r: source.r * (1 - da) + dst.r * (1 - sa),
        g: source.g * (1 - da) + dst.g * (1 - sa),
        b: source.b * (1 - da) + dst.b * (1 - sa),
        a: source.a * (1 - da) + dst.a * (1 - sa),
      }
    case 'add':
      return {
        r: clamp(source.r + dst.r, 0, FULL),
        g: clamp(source.g + dst.g, 0, FULL),
        b: clamp(source.b + dst.b, 0, FULL),
        a: clamp(source.a + dst.a, 0, FULL),
      }
    default:
      return source
  }
}
const create_image = (renderer, width, height, format = RGBA_FORMAT) => {
  if (!(width > 0) || !(height > 0)) return new Error(`dominux: invalid image size ${width}x${height}`)
  const image = { width, height, format, pixels: new Uint8Array(width * height * BPP), owned: true }
  renderer.images.add(image)
  return image
}
const clip_list = (clip) => {
  if (clip == null) return [null]
  return Array.isArray(clip) ? clip : [clip]
}
const target_area = (image, rect, clip) => {
  const left = Math.max(0, Math.floor(rect.x ?? 0))
  const top = Math.max(0, Math.floor(rect.y ?? 0))
  const right = Math.min(image.width, Math.ceil((rect.x ?? 0) + (rect.width ?? 0)))
  const bottom = Math.min(image.height, Math.ceil((rect.y ?? 0) + (rect.height ?? 0)))
  if (clip === null) return { left, top, right, bottom }
  const clip_left = Math.max(left, Math.floor(clip.x)), clip_top = Math.max(top, Math.floor(clip.y))
  const clip_right = Math.min(right, Math.ceil(clip.x + clip.width))
  const clip_bottom = Math.min(bottom, Math.ceil(clip.y + clip.height))
  return { left: clip_left, top: clip_top, right: clip_right, bottom: clip_bottom }
}
const span = (area) => area.right > area.left && area.bottom > area.top
const paint = (image, area, color, op) => {
  const source = premultiplied(color)
  for (let y = area.top; y < area.bottom; y++) {
    for (let x = area.left; x < area.right; x++) {
      write_pixel(image, x, y, source, op)
    }
  }
}
const read_pixel = (image, x, y) => {
  const offset = (y * image.width + x) * BPP
  return {
    b: image.pixels[offset],
    g: image.pixels[offset + 1],
    r: image.pixels[offset + 2],
    a: image.pixels[offset + 3],
  }
}
const stored = (value) => clamp(Math.round(value), 0, FULL)
const write_pixel = (image, x, y, source, op) => {
  const offset = (y * image.width + x) * BPP
  const dst = {
    b: image.pixels[offset],
    g: image.pixels[offset + 1],
    r: image.pixels[offset + 2],
    a: image.pixels[offset + 3],
  }
  const out = blend(dst, source, op)
  image.pixels[offset] = stored(out.b)
  image.pixels[offset + 1] = stored(out.g)
  image.pixels[offset + 2] = stored(out.r)
  image.pixels[offset + 3] = stored(out.a)
}
const sample = (image, x, y) =>
  read_pixel(image, clamp(Math.floor(x), 0, image.width - 1), clamp(Math.floor(y), 0, image.height - 1))
const weight = (from, to, t) => from + (to - from) * t
const blend_texel = (a, b, c, d, tx, ty) => ({
  b: weight(weight(a.b, b.b, tx), weight(c.b, d.b, tx), ty),
  g: weight(weight(a.g, b.g, tx), weight(c.g, d.g, tx), ty),
  r: weight(weight(a.r, b.r, tx), weight(c.r, d.r, tx), ty),
  a: weight(weight(a.a, b.a, tx), weight(c.a, d.a, tx), ty),
})
const sample_linear = (image, x, y) => {
  const fx = clamp(clamp(x, 0, image.width) - 0.5, 0, image.width - 1)
  const fy = clamp(clamp(y, 0, image.height) - 0.5, 0, image.height - 1), x0 = Math.floor(fx), y0 = Math.floor(fy)
  const x1 = Math.min(x0 + 1, image.width - 1), y1 = Math.min(y0 + 1, image.height - 1)
  return blend_texel(
    read_pixel(image, x0, y0),
    read_pixel(image, x1, y0),
    read_pixel(image, x0, y1),
    read_pixel(image, x1, y1),
    fx - x0,
    fy - y0,
  )
}
const fetch = (image, x, y, linear) => (linear ? sample_linear(image, x, y) : sample(image, x, y))
const coverage = (image, x, y, linear) => {
  const texel = fetch(image, x, y, linear)
  return image.format === A8_FORMAT ? texel.r : texel.a
}
const scale_texel = (texel, factor) => ({
  r: texel.r * factor,
  g: texel.g * factor,
  b: texel.b * factor,
  a: texel.a * factor,
})
const image_pixel = (op, x, y) => {
  const dst = op.dst
  const src = op.src ?? { x: 0, y: 0, width: op.image.width, height: op.image.height }, linear = op.filter === 'linear'
  const u = (x + 0.5 - dst.x) / (dst.width || 1), v = (y + 0.5 - dst.y) / (dst.height || 1)
  const texel = fetch(op.image, src.x + u * src.width, src.y + v * src.height, linear)
  if (op.image.opaque === true || op.opaque === true) texel.a = FULL
  if (op.mask == null) return texel
  const maskSrc = op.maskSrc ?? { x: 0, y: 0, width: op.mask.width, height: op.mask.height }
  const covered = coverage(op.mask, maskSrc.x + u * maskSrc.width, maskSrc.y + v * maskSrc.height, linear)
  return scale_texel(texel, covered / FULL)
}
const paint_image = (target, op, clip) => {
  const area = target_area(target, op.dst, clip)
  if (!span(area)) return
  for (let y = area.top; y < area.bottom; y++) {
    for (let x = area.left; x < area.right; x++) {
      write_pixel(target, x, y, image_pixel(op, x, y), op.op ?? 'over')
    }
  }
}
const paint_mask = (target, op, clip) => {
  const area = target_area(target, op.dst, clip)
  if (!span(area)) return
  const source = premultiplied(op.color ?? { r: 1, g: 1, b: 1, a: 1 })
  const src = op.maskSrc ?? { x: 0, y: 0, width: op.mask.width, height: op.mask.height }
  for (let y = area.top; y < area.bottom; y++) {
    for (let x = area.left; x < area.right; x++) {
      const u = (x + 0.5 - op.dst.x) / (op.dst.width || 1), v = (y + 0.5 - op.dst.y) / (op.dst.height || 1)
      const covered = coverage(op.mask, src.x + u * src.width, src.y + v * src.height)
      write_pixel(target, x, y, scale_texel(source, covered / FULL), op.op ?? 'over')
    }
  }
}
const edge = (ax, ay, bx, by, px, py) => (px - ax) * (by - ay) - (py - ay) * (bx - ax)
const top_left = (from, to) => to.y < from.y || (to.y === from.y && to.x > from.x)
const inside_edge = (from, to, point) => {
  const value = edge(from.x, from.y, to.x, to.y, point.x, point.y)
  return top_left(from, to) ? value <= 0 : value < 0
}
const in_triangle = (a, b, c, px, py) => {
  const area = edge(a.x, a.y, b.x, b.y, c.x, c.y)
  if (area === 0) return false
  const [first, second, third] = area < 0 ? [a, b, c] : [a, c, b], point = { x: px, y: py }
  return inside_edge(first, second, point) && inside_edge(second, third, point) && inside_edge(third, first, point)
}
const vertex_source = (vertex, fallback) => {
  if (vertex.color !== undefined) return vertex.color
  if (vertex.r !== undefined || vertex.a !== undefined) {
    return { r: vertex.r ?? 0, g: vertex.g ?? 0, b: vertex.b ?? 0, a: vertex.a ?? 1 }
  }
  return fallback
}
const paint_triangles = (target, op, clip) => {
  const vertices = op.vertices ?? []
  const fallback = op.color ?? { r: 1, g: 1, b: 1, a: 1 }
  for (let index = 0; index + 2 < vertices.length; index += 3) {
    const triangle = [vertices[index], vertices[index + 1], vertices[index + 2]]
    const left = Math.floor(Math.min(...triangle.map((vertex) => vertex.x)))
    const top = Math.floor(Math.min(...triangle.map((vertex) => vertex.y)))
    const right = Math.ceil(Math.max(...triangle.map((vertex) => vertex.x)))
    const bottom = Math.ceil(Math.max(...triangle.map((vertex) => vertex.y)))
    const area = target_area(target, { x: left, y: top, width: right - left, height: bottom - top }, clip)
    if (!span(area)) continue
    const source = premultiplied(vertex_source(triangle[0], fallback))
    for (let y = area.top; y < area.bottom; y++) {
      for (let x = area.left; x < area.right; x++) {
        if (in_triangle(triangle[0], triangle[1], triangle[2], x + 0.5, y + 0.5)) {
          write_pixel(target, x, y, source, op.op ?? 'over')
        }
      }
    }
  }
}
const upload = (op) => {
  const image = op.image
  const single = image.format === A8_FORMAT || op.stride === op.width
  for (let row = 0; row < op.height; row++) {
    for (let column = 0; column < op.width; column++) {
      const x = op.x + column, y = op.y + row
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue
      const offset = (y * image.width + x) * BPP
      if (single) {
        const value = op.bytes[row * op.stride + column] ?? 0
        image.pixels[offset] = value
        image.pixels[offset + 1] = value
        image.pixels[offset + 2] = value
        image.pixels[offset + 3] = value
        continue
      }
      const source = row * op.stride + column * BPP
      image.pixels[offset] = op.bytes[source] ?? 0
      image.pixels[offset + 1] = op.bytes[source + 1] ?? 0
      image.pixels[offset + 2] = op.bytes[source + 2] ?? 0
      image.pixels[offset + 3] = op.bytes[source + 3] ?? 0
    }
  }
}
const snapshot = (image, rect) => {
  const left = clamp(Math.floor(rect.x), 0, image.width)
  const top = clamp(Math.floor(rect.y), 0, image.height)
  const right = clamp(Math.ceil(rect.x + rect.width), left, image.width)
  const bottom = clamp(Math.ceil(rect.y + rect.height), top, image.height), width = right - left, height = bottom - top
  if (!(width > 0) || !(height > 0)) return null
  const pixels = new Uint8Array(width * height * BPP)
  for (let row = 0; row < height; row++) {
    const from = ((top + row) * image.width + left) * BPP
    pixels.set(image.pixels.subarray(from, from + width * BPP), row * width * BPP)
  }
  return { x: left, y: top, width, height, format: image.format, opaque: image.opaque, pixels }
}
const shifted_to = (rect, snapped) => ({
  x: rect.x - snapped.x,
  y: rect.y - snapped.y,
  width: rect.width,
  height: rect.height,
})
const detach = (op) => {
  let source = op
  if (op.image === op.target) {
    const rect = op.src ?? { x: 0, y: 0, width: op.image.width, height: op.image.height }
    const snapped = snapshot(op.image, rect)
    if (snapped === null) return null
    source = { ...source, image: snapped, src: shifted_to(rect, snapped) }
  }
  if (op.mask != null && op.mask === op.target) {
    const rect = op.maskSrc ?? { x: 0, y: 0, width: op.mask.width, height: op.mask.height }
    const snapped = snapshot(op.mask, rect)
    if (snapped === null) return null
    source = { ...source, mask: snapped, maskSrc: shifted_to(rect, snapped) }
  }
  return source
}
const apply_image = (op) => {
  const source = detach(op)
  if (source === null) return
  for (const clip of clip_list(source.clip)) paint_image(source.target, source, clip)
}
const apply = (op) => {
  if (op.kind === 'upload') {
    upload(op)
    return
  }
  if (op.kind === 'triangles') {
    for (const clip of clip_list(op.clip)) paint_triangles(op.target, op, clip)
    return
  }
  if (op.kind === 'clear') {
    paint(
      op.target,
      target_area(op.target, { x: 0, y: 0, width: op.target.width, height: op.target.height }, null),
      op.color,
      'src',
    )
    return
  }
  if (op.kind === 'fill') {
    for (const clip of clip_list(op.clip)) paint(op.target, target_area(op.target, op, clip), op.color, op.op ?? 'src')
    return
  }
  if (op.kind === 'mask') {
    const source = detach(op)
    if (source === null) return
    for (const clip of clip_list(source.clip)) paint_mask(source.target, source, clip)
    return
  }
  if (op.kind === 'image' || op.kind === 'copy') apply_image(op)
}
const references = (op, image) => op.image === image || op.mask === image || op.source === image || op.target === image
const drain_frees = (renderer) => {
  if (renderer.pendingFrees.size === 0) return
  for (const image of [...renderer.pendingFrees]) {
    if (renderer.ops.some((op) => references(op, image))) continue
    renderer.pendingFrees.delete(image)
    renderer.images.delete(image)
    image.pixels = null
  }
}
const flush = async (renderer) => {
  const ops = renderer.ops
  renderer.ops = []
  for (const op of ops) apply(op)
  drain_frees(renderer)
}
const readback = async (renderer, image, area) => {
  await flush(renderer)
  const width = area?.width ?? image.width, height = area?.height ?? image.height, x = area?.x ?? 0, y = area?.y ?? 0
  const out = new Uint8Array(width * height * BPP)
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const source = ((clamp(y + row, 0, image.height - 1)) * image.width + clamp(x + column, 0, image.width - 1)) * BPP
      const offset = (row * width + column) * BPP
      out[offset] = image.pixels[source]
      out[offset + 1] = image.pixels[source + 1]
      out[offset + 2] = image.pixels[source + 2]
      out[offset + 3] = image.pixels[source + 3]
    }
  }
  return out
}
const scanout_of = (state, renderer) => {
  const root = state.resources.get(state.screen.root)
  const width = root?.width ?? state.screen.width, height = root?.height ?? state.screen.height, existing = root?.image
  if (existing != null && existing.width === width && existing.height === height) return existing
  const image = create_image(renderer, width, height)
  if (image instanceof Error) return null
  if (root != null) {
    image.opaque = root.depth !== 32
    root.image = image
    root.imageWidth = width
    root.imageHeight = height
  }
  return image
}
export const install_software = (state) => {
  const backend = state.backend
  if (backend == null) return null
  const renderer = {
    software: true,
    ctx: null,
    ops: [],
    images: new Set(),
    pendingFrees: new Set(),
    serial: Promise.resolve(),
    pending: false,
  }
  renderer.image = (width, height, format) => create_image(renderer, width, height, format)
  renderer.view = () => null
  renderer.framebuffer = () => null
  renderer.queue = (op) => {
    renderer.ops.push(op)
  }
  renderer.upload = async (image, area) => {
    renderer.ops.push({
      kind: 'upload',
      image,
      x: area.x,
      y: area.y,
      width: area.width,
      height: area.height,
      stride: area.stride,
      bytes: area.bytes,
    })
  }
  renderer.flush = (options) => flush(renderer)
  renderer.readback = (image, area) => readback(renderer, image, area)
  renderer.free_image = async (image) => {
    if (image != null) renderer.pendingFrees.add(image)
    return null
  }
  renderer.destroy = async () => {
    renderer.ops = []
    renderer.pendingFrees.clear()
    for (const image of renderer.images) image.pixels = null
    renderer.images.clear()
    return null
  }
  const scanout = scanout_of(state, renderer)
  if (scanout === null) return null
  backend.renderer = renderer
  backend.scanoutImage = scanout
  return renderer
}
