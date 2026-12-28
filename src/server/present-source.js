const dimensions = (window, pixmap, record) =>
  pixmap.width === window.width && pixmap.height === window.height &&
  (record.xOffset ?? 0) === 0 && (record.yOffset ?? 0) === 0
export const can_sample = (state, window, pixmap, image, record) =>
  state.backend?.renderer?.software !== true &&
  image != null && image.imported === true && pixmap != null && pixmap.fd >= 0 && dimensions(window, pixmap, record)
export const source_token = (window) => window?.presentSource ?? null
export const source_image = (window) => {
  const source = window?.presentSource ?? null
  if (source === null) return null
  return source.width !== window.width || source.height !== window.height ? null : source.image
}
const remember_window = (pixmap, window) => {
  if (!(pixmap.presentWindows instanceof Set)) pixmap.presentWindows = new Set()
  pixmap.presentWindows.add(window)
}
const forget_window = (source, window) => {
  if (source?.pixmap?.presentWindows instanceof Set) source.pixmap.presentWindows.delete(window)
}
const source_records = (source) => {
  if (source == null) return []
  if (Array.isArray(source.records)) return source.records
  return source.record == null ? [] : [source.record]
}
export const records_of = source_records
export const attach = (window, pixmap, image, record) => {
  const previous = window.presentSource ?? null
  const same = previous !== null && previous.pixmap === pixmap
  const records = same ? [...source_records(previous), record] : [record]
  window.presentSource = { pixmap, image, record, records, width: pixmap.width, height: pixmap.height }
  remember_window(pixmap, window)
  if (same) return null
  forget_window(previous, window)
  return previous
}
export const detach = (window) => {
  const source = window?.presentSource ?? null
  if (source === null) return null
  window.presentSource = null
  forget_window(source, window)
  return source
}
export const detach_pixmap = (pixmap) => {
  const windows = [...(pixmap?.presentWindows ?? [])]
  const sources = []
  if (pixmap != null) pixmap.presentWindows = new Set()
  for (const window of windows) {
    if (window.presentSource?.pixmap !== pixmap) continue
    sources.push(window.presentSource)
    window.presentSource = null
  }
  return sources
}
