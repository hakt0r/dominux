import { palette_of } from './theme.js'
const MIN_SCALE_ROOM = 10, font_scale = (height) => Math.max(1, Math.round(height / 16))
export const create_engine = ({ width = 1920, height = 24, theme = {}, scale = null } = {}) => {
  const palette = palette_of(theme), size = { width: Math.max(1, width), height: Math.max(1, height) }
  return {
    get width() {
      return size.width
    },
    get height() {
      return size.height
    },
    get palette() {
      return palette
    },
    get scale() {
      return Math.max(1, Math.min(scale ?? font_scale(size.height), Math.floor(size.height / MIN_SCALE_ROOM)))
    },
  }
}
