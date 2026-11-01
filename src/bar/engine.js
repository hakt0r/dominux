import { paint_frame } from './paint.js'
import { palette_of } from './theme.js'

const MIN_SCALE_ROOM = 10

const font_scale = (height) => Math.max(1, Math.round(height / 16))

export const create_engine = ({ width = 1920, height = 24, theme = {}, scale = null, tray = true, dock_width = 0, text = null } = {}) => {
  const palette = palette_of(theme)
  const layout = Object.freeze({ tray, dock_width, text })
  let size = { width: Math.max(1, width), height: Math.max(1, height) }
  let frame = new Uint8Array(size.width * size.height * 4)
  const scale_for = () => {
    const wanted = scale ?? font_scale(size.height)
    return Math.max(1, Math.min(wanted, Math.floor(size.height / MIN_SCALE_ROOM)))
  }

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
      return scale_for()
    },
    resize(next_width, next_height) {
      const width_next = Math.max(1, Math.round(next_width))
      const height_next = Math.max(1, Math.round(next_height))
      if (width_next === size.width && height_next === size.height) return frame
      size = { width: width_next, height: height_next }
      frame = new Uint8Array(size.width * size.height * 4)
      return frame
    },
    render(model, history) {
      return paint_frame(frame, size.width, size.height, model, palette, scale_for(), history, layout)
    },
  }
}
