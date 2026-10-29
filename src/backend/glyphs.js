// glyphs — the A8 glyph atlas that AddGlyphs fills and CompositeGlyphs masks with.

import { renderer_of } from '../server/render_ops.js'

const ATLAS_SIZE = 2048
const SHELF_PAD = 1
const WHITE = 0xff
const the_error = (error) => error

export const ensure_atlas = (state) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const cached = state.backend.glyphAtlas
  if (cached !== undefined && cached.renderer === renderer) return cached
  const image = renderer.image(ATLAS_SIZE, ATLAS_SIZE)
  if (image === null || image === undefined || image instanceof Error) return null
  const atlas = { renderer, image, x: 0, y: 0, rowHeight: 0 }
  state.backend.glyphAtlas = atlas
  return atlas
}

const allocate = (atlas, width, height) => {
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
    x: rect.x, y: rect.y, width: rect.width, height: rect.height, stride: rect.width * 4, bytes,
  })).catch(the_error)
}

export const upload_glyph = (state, glyphset, id, glyph) => {
  if (glyph === null || glyph === undefined) return null
  if (!(glyph.width > 0) || !(glyph.height > 0)) return null
  if (glyph.atlas !== null && glyph.atlas !== undefined) return glyph.atlas
  const atlas = ensure_atlas(state)
  if (atlas === null) return null
  const rect = allocate(atlas, glyph.width, glyph.height)
  if (rect === null) return null
  upload_rect(atlas, rect, glyph)
  glyph.atlas = rect
  return rect
}

export const glyph_rect = (glyphset, id) => glyphset?.glyphs.get(id)?.atlas ?? null
