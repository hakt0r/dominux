import { scale_down } from './scale.js'

const BYTES_PER_PIXEL = 4

const valid = (icon) =>
  icon !== null && icon !== undefined && typeof icon === 'object' &&
  icon.width > 0 && icon.height > 0 &&
  icon.rgba !== null && icon.rgba !== undefined &&
  icon.rgba.length >= icon.width * icon.height * BYTES_PER_PIXEL

const clip = (value, low, high) => Math.max(low, Math.min(high, Math.round(value)))

export const overlay_icon = (base, overlay) => {
  if (!valid(base)) return valid(overlay) ? overlay : null
  if (!valid(overlay)) return base
  const fitted = overlay.width > base.width || overlay.height > base.height
    ? scale_down(overlay, Math.max(base.width, base.height))
    : overlay
  const width = base.width
  const height = base.height
  const rgba = new Uint8Array(base.rgba)
  const columns = Math.min(width, fitted.width)
  const rows = Math.min(height, fitted.height)
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const at = (y * width + x) * BYTES_PER_PIXEL
      const src = (y * fitted.width + x) * BYTES_PER_PIXEL
      const alpha = fitted.rgba[src + 3] / 255
      if (alpha <= 0) continue
      const below = rgba[at + 3] / 255
      const out_alpha = alpha + below * (1 - alpha)
      if (out_alpha <= 0) continue
      for (let channel = 0; channel < 3; channel += 1) {
        rgba[at + channel] = clip(
          (fitted.rgba[src + channel] * alpha + rgba[at + channel] * below * (1 - alpha)) / out_alpha,
          0,
          255,
        )
      }
      rgba[at + 3] = clip(out_alpha * 255, 0, 255)
    }
  }
  return { width, height, rgba }
}

export const compose_status_icon = ({ icon = null, attention = null, overlay = null, status = '' } = {}) => {
  const base = status === 'NeedsAttention' && valid(attention) ? attention : icon
  return overlay === null || overlay === undefined ? base : overlay_icon(base, overlay)
}
