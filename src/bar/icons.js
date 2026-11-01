// icons — draw a StatusNotifierItem's RGBA pixmap into the bar's BGRA frame.
// The pixmaps arrive as straight RGBA at whatever size the app published, so
// this scales to the slot (nearest neighbour is right at 16-22 px) and blends
// over the pixels the field already painted.

const ALPHA_MAX = 255
const RGB_MAX = 255

const blend_channel = (source, destination, alpha) =>
  Math.round((source * alpha + destination * (ALPHA_MAX - alpha)) / ALPHA_MAX)

const sample = (icon, source_x, source_y) => {
  const at = (source_y * icon.width + source_x) * 4
  return [icon.rgba[at], icon.rgba[at + 1], icon.rgba[at + 2], icon.rgba[at + 3]]
}

export const icon_box = (icon, x, y, size) => {
  if (icon === null || icon === undefined || icon.width <= 0 || icon.height <= 0) return null
  const scale = Math.min(size / icon.width, size / icon.height)
  const width = Math.max(1, Math.round(icon.width * scale))
  const height = Math.max(1, Math.round(icon.height * scale))
  return { x: x + Math.floor((size - width) / 2), y: y + Math.floor((size - height) / 2), width, height }
}

export const draw_icon = (frame, width, height, icon, x, y, size) => {
  const box = icon_box(icon, x, y, size)
  if (box === null) return false
  for (let row = 0; row < box.height; row++) {
    const destination_y = box.y + row
    if (destination_y < 0 || destination_y >= height) continue
    const source_y = Math.min(icon.height - 1, Math.floor((row * icon.height) / box.height))
    for (let column = 0; column < box.width; column++) {
      const destination_x = box.x + column
      if (destination_x < 0 || destination_x >= width) continue
      const source_x = Math.min(icon.width - 1, Math.floor((column * icon.width) / box.width))
      const [red, green, blue, alpha] = sample(icon, source_x, source_y)
      if (alpha === 0) continue
      const at = (destination_y * width + destination_x) * 4
      frame[at] = blend_channel(blue, frame[at], alpha)
      frame[at + 1] = blend_channel(green, frame[at + 1], alpha)
      frame[at + 2] = blend_channel(red, frame[at + 2], alpha)
      frame[at + 3] = RGB_MAX
    }
  }
  return true
}
