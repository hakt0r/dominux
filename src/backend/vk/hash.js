// hash — a trace-only digest of a rectangle read straight from an exported
// scanout dma-buf. The flip path owns that memory, so a digest taken before the
// buffer is recomposed is exactly what the previous flip put on the panel; it
// never touches the GPU or the readback path.

import { load_shim } from '../shim.js'
import { PROT_READ, MAP_SHARED } from '../drm.js'

const FNV_OFFSET = 0x811c9dc5
const FNV_PRIME = 0x01000193
const the_null = () => null

const fnv1a = (hash, bytes) => {
  let value = hash
  for (let index = 0; index < bytes.length; index++) value = Math.imul(value ^ bytes[index], FNV_PRIME) >>> 0
  return value
}

const mapping_of = async (shim, image) => {
  if (image.traceMap !== undefined) return image.traceMap
  const usable = image.fd >= 0 && image.stride > 0 && image.height > 0
  image.traceMap = usable ? await map_export(shim, image) : null
  return image.traceMap
}

const map_export = async (shim, image) => {
  const bytes = image.stride * image.height
  const ptr = await shim.mmap(bytes, PROT_READ, MAP_SHARED, image.fd, 0).catch(the_null)
  return ptr === null ? null : { ptr }
}

const clamped = (image, rect) => {
  const x = Math.max(0, Math.min(image.width - 1, Math.floor(rect.x)))
  const y = Math.max(0, Math.min(image.height - 1, Math.floor(rect.y)))
  return {
    x,
    y,
    width: Math.max(1, Math.min(image.width - x, Math.floor(rect.width))),
    height: Math.max(1, Math.min(image.height - y, Math.floor(rect.height))),
  }
}

export const hash_export_rect = async (image, rect) => {
  if (image === null || image === undefined || !(image.width > 0) || !(image.height > 0)) return null
  const shim = await load_shim()
  const map = await mapping_of(shim, image)
  if (map === null) return null
  const area = clamped(image, rect)
  let hash = FNV_OFFSET
  for (let row = 0; row < area.height; row++) {
    const at = await shim.ptr_offset(map.ptr, area.y * image.stride + row * image.stride + area.x * 4)
    const bytes = await shim.read_bytes(at, area.width * 4)
    hash = fnv1a(hash, bytes)
  }
  return { rect: `${area.x},${area.y},${area.width},${area.height}`, h: hash.toString(16).padStart(8, '0') }
}
