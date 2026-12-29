export const icon_box = (icon, x, y, size) => {
  if (icon === null || icon === undefined || icon.width <= 0 || icon.height <= 0) return null
  const scale = Math.min(size / icon.width, size / icon.height)
  const width = Math.min(size, Math.max(1, Math.round(icon.width * scale))),
    height = Math.min(size, Math.max(1, Math.round(icon.height * scale)))
  return { x: x + Math.floor((size - width) / 2), y: y + Math.floor((size - height) / 2), width, height }
}
