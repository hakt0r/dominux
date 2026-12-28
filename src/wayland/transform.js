import { logical_to_pixels, pixels_to_logical } from './scale.js'
const FIXED_SCALE = 256
const fixed_to_float = (value) => Number(value) / FIXED_SCALE
export const rect = (x, y, width, height) => ({ x, y, width, height })
const clip_rect = (box, bounds) => {
  if (box === null || box === undefined || bounds === null || bounds === undefined) return null
  const x = Math.max(box.x, bounds.x)
  const y = Math.max(box.y, bounds.y)
  const right = Math.min(box.x + box.width, bounds.x + bounds.width)
  const bottom = Math.min(box.y + box.height, bounds.y + bounds.height)
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null
}
export const transform_size = (
  width,
  height,
  transform,
) => (transform === 1 || transform === 3 ? { width: height, height: width } : { width, height })
const surface_size = (bufferWidth, bufferHeight, bufferScale, transform) => {
  const scale = bufferScale > 0 ? bufferScale : 1
  const rotated = transform_size(bufferWidth, bufferHeight, transform)
  return { width: Math.floor(rotated.width / scale), height: Math.floor(rotated.height / scale) }
}
const inverse_rect = (box, bufferWidth, bufferHeight, bufferScale, transform) => {
  const scale = bufferScale > 0 ? bufferScale : 1
  const oriented = transform_size(bufferWidth, bufferHeight, transform)
  const x = Math.round(box.x * scale)
  const y = Math.round(box.y * scale)
  const width = Math.round(box.width * scale)
  const height = Math.round(box.height * scale)
  if (transform === 0) return { x, y, width, height }
  if (transform === 2) return { x: oriented.width - x - width, y: oriented.height - y - height, width, height }
  if (transform === 1) return { x: bufferWidth - y - height, y: x, width: height, height: width }
  return { x: y, y: bufferHeight - x - width, width: height, height: width }
}
export const source_rect = (entry, bufferWidth, bufferHeight) => {
  const source = entry.viewport?.source
  if (source === null || source === undefined) return rect(0, 0, bufferWidth, bufferHeight)
  const box = rect(
    fixed_to_float(source.x),
    fixed_to_float(source.y),
    fixed_to_float(source.width),
    fixed_to_float(source.height),
  )
  const pixels = inverse_rect(
    box,
    bufferWidth,
    bufferHeight,
    entry.bufferScale > 0 ? entry.bufferScale : 1,
    entry.bufferTransform ?? 0,
  )
  return clip_rect(pixels, rect(0, 0, bufferWidth, bufferHeight)) ?? rect(0, 0, bufferWidth, bufferHeight)
}
export const destination_pixels = (entry, bufferWidth, bufferHeight, scale120) => {
  const base = surface_size(
    bufferWidth,
    bufferHeight,
    entry.bufferScale > 0 ? entry.bufferScale : 1,
    entry.bufferTransform ?? 0,
  )
  const source = entry.viewport?.source
  const destination = entry.viewport?.destination
  const logicalSource = source === null || source === undefined
    ? base
    : { width: Math.round(fixed_to_float(source.width)), height: Math.round(fixed_to_float(source.height)) }
  const logical = destination !== null && destination !== undefined
    ? { width: destination.width, height: destination.height }
    : logicalSource
  return {
    logical,
    width: Math.max(1, logical_to_pixels(logical.width, scale120)),
    height: Math.max(1, logical_to_pixels(logical.height, scale120)),
  }
}
export const surface_damage_to_buffer = (entry, boxes, bufferWidth, bufferHeight) => {
  const scale = entry.bufferScale > 0 ? entry.bufferScale : 1
  const transform = entry.bufferTransform ?? 0
  const bounds = rect(0, 0, bufferWidth, bufferHeight)
  const oriented = transform_size(bufferWidth, bufferHeight, transform)
  const convert = (box) => {
    const scaled = rect(
      Math.round(box.x * scale),
      Math.round(box.y * scale),
      Math.round(box.width * scale),
      Math.round(box.height * scale),
    )
    if (transform === 0) return scaled
    if (transform === 2) {
      return rect(
        oriented.width - scaled.x - scaled.width,
        oriented.height - scaled.y - scaled.height,
        scaled.width,
        scaled.height,
      )
    }
    if (transform === 1) return rect(bufferWidth - scaled.y - scaled.height, scaled.x, scaled.height, scaled.width)
    return rect(scaled.y, bufferHeight - scaled.x - scaled.width, scaled.height, scaled.width)
  }
  return boxes.map(convert).map((box) => clip_rect(box, bounds)).filter((box) => box !== null)
}
export const configure_size = (windowWidth, windowHeight, scale120) => ({
  width: Math.max(1, pixels_to_logical(windowWidth, scale120)),
  height: Math.max(1, pixels_to_logical(windowHeight, scale120)),
})
