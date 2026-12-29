import { mark_damage } from 'rt:x11/server/damage.js'
import { image as paint_image, renderer_of } from '../render_ops.js'
import { image_for_pixmap } from '../drawables.js'
import { with_pin } from '../../backend/pixmap.js'
import { the_error, the_null } from '../../async.js'
import { error_reporter } from '../report.js'
import { MISSING } from './state.js'
export const report = error_reporter('present')
const upload = async (renderer, pixmap, image) => {
  if (renderer.software !== true || typeof pixmap.read !== 'function') return null
  const frame = await with_pin(pixmap, () => pixmap.read()).catch(the_error)
  if (frame === null || frame instanceof Error) return null
  const area = { x: 0, y: 0, width: pixmap.width, height: pixmap.height, stride: frame.stride, bytes: frame.bytes }
  await Promise.resolve(renderer.upload(image, area)).catch(the_error)
  return null
}
const copy_failed = (reason) => report(Object.assign(new Error(reason), { name: 'PresentCopyError' }))
const missing_reason = (pixmap) =>
  pixmap?.importError ? 'the pixmap has no image: ' + pixmap.importError : 'the pixmap has no image'
const blank_import = (renderer, pixmap, image) =>
  renderer.software !== true && pixmap.fd >= 0 && image.imported !== true
export const cached_image = (pixmap) => {
  const image = pixmap?.image ?? null
  if (image === null) return null
  return pixmap.imageWidth === pixmap.width && pixmap.imageHeight === pixmap.height ? image : null
}
export const presented_image = (state, pixmap) =>
  pixmap == null ? Promise.resolve(null) : with_pin(pixmap, () => image_for_pixmap(state, pixmap)).catch(the_null)
export const copy_pixmap = async (state, record, prepared = null) => {
  const window = state.resources.get(record.window), pixmap = state.resources.get(record.pixmap)
  if (window === undefined || pixmap === undefined) return MISSING
  const renderer = renderer_of(state)
  if (renderer === null) return copy_failed('no window, pixmap or renderer')
  const source = prepared ?? cached_image(pixmap) ?? await with_pin(pixmap, () => image_for_pixmap(state, pixmap))
  if (source === null) return copy_failed(missing_reason(pixmap))
  if (blank_import(renderer, pixmap, source)) return copy_failed('the dma-buf import fell back to a blank image')
  await upload(renderer, pixmap, source)
  const box = { x: 0, y: 0, width: pixmap.width, height: pixmap.height }
  paint_image(state, window, source, box, { ...box, x: record.xOffset, y: record.yOffset }, 'src')
  mark_damage(state, record.window, 0, 0, window.width, window.height)
  if (renderer.software === true) await Promise.resolve(renderer.flush({ wait: true })).catch(the_error)
  return null
}
export const released = (state, pixmap) => {
  const backend = state.backend, direct = backend?.direct
  if (direct != null && direct.pixmap === pixmap) return false
  return backend?.directPending !== true
}
