import { renderer_of } from '../server/render_ops.js'
import { the_error } from '../async.js'
const ATLAS_SIZE = 2048, SHELF_PAD = 1, WHITE = 0xff, CHUNK = 4096
export const ensure_atlas = (state) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const cached = state.backend.glyphAtlas
  if (cached !== undefined && cached.renderer === renderer) return cached
  const image = renderer.image(ATLAS_SIZE, ATLAS_SIZE)
  if (image == null || image instanceof Error) return null
  const atlas = { renderer, image, x: 0, y: 0, rowHeight: 0, free: [], entries: new Map() }
  state.backend.glyphAtlas = atlas
  return atlas
}
const shelf = (atlas, width, height) => {
  if (width > ATLAS_SIZE || height > ATLAS_SIZE) return null
  if (atlas.x + width > ATLAS_SIZE) {
    atlas.x = 0
    atlas.y += atlas.rowHeight + SHELF_PAD
    atlas.rowHeight = 0
  }
  if (atlas.y + height > ATLAS_SIZE) return null
  const rect = { x: atlas.x, y: atlas.y, width, height }
  atlas.x += width + SHELF_PAD
  atlas.rowHeight = Math.max(atlas.rowHeight, height)
  return rect
}
const take_free = (atlas, width, height) => {
  const index = atlas.free.findIndex((rect) => rect.width === width && rect.height === height)
  if (index < 0) return null
  return atlas.free.splice(index, 1)[0]
}
const allocate = (atlas, width, height) => take_free(atlas, width, height) ?? shelf(atlas, width, height)
const coverage = (glyph, x, y) => glyph.bitmap[y * glyph.stride + x] ?? 0
const atlas_bytes = (rect, glyph) => {
  const bytes = new Uint8Array(rect.width * rect.height * 4)
  for (let y = 0; y < rect.height; y++) {
    for (let x = 0; x < rect.width; x++) {
      const offset = (y * rect.width + x) * 4
      bytes[offset] = WHITE
      bytes[offset + 1] = WHITE
      bytes[offset + 2] = WHITE
      bytes[offset + 3] = coverage(glyph, x, y)
    }
  }
  return bytes
}
const upload_rect = (atlas, rect, glyph) => {
  const bytes = atlas_bytes(rect, glyph)
  Promise.resolve(atlas.renderer.upload(atlas.image, {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    stride: rect.width * 4,
    bytes,
  })).catch(the_error)
}
const encode = (bytes) => {
  let text = ''
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK))
  }
  return text
}
const glyph_key = (glyph) => `${glyph.width}x${glyph.height}x${glyph.stride}:${encode(glyph.bitmap)}`
export const upload_glyph = (state, glyphset, id, glyph) => {
  if (glyph == null) return null
  if (!(glyph.width > 0) || !(glyph.height > 0)) return null
  if (glyph.atlas != null) return glyph.atlas
  const atlas = ensure_atlas(state)
  if (atlas === null) return null
  const key = glyph_key(glyph), shared = atlas.entries.get(key)
  if (shared !== undefined) {
    shared.refs += 1
    glyph.atlas = shared.rect
    glyph.atlasKey = key
    return shared.rect
  }
  const rect = allocate(atlas, glyph.width, glyph.height)
  if (rect === null) return null
  upload_rect(atlas, rect, glyph)
  atlas.entries.set(key, { rect, refs: 1 })
  glyph.atlas = rect
  glyph.atlasKey = key
  return rect
}
export const release_glyph = (state, glyph) => {
  if (glyph == null || glyph.atlas == null) return
  const atlas = state.backend?.glyphAtlas ?? null, key = glyph.atlasKey ?? null
  const entry = key === null ? undefined : atlas?.entries.get(key)
  glyph.atlas = null
  glyph.atlasKey = null
  if (entry === undefined) return
  entry.refs -= 1
  if (entry.refs > 0) return
  atlas.entries.delete(key)
  atlas.free.push(entry.rect)
}
export const glyph_rect = (glyphset, id) => glyphset?.glyphs.get(id)?.atlas ?? null
export const mask_image = (state, width, height) => {
  if (!(width > 0) || !(height > 0)) return null
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const cached = state.backend.glyphMask
  if (
    cached !== undefined && cached.renderer === renderer && cached.image.width >= width &&
    cached.image.height >= height
  ) return cached.image
  if (cached !== undefined && cached.renderer === renderer) renderer.free_image?.(cached.image)
  const image = renderer.image(width, height)
  if (image == null || image instanceof Error) return null
  state.backend.glyphMask = { renderer, image }
  return image
}
