// present-source — a presented dma-buf is sampled where it lies. Copying it into
// a per-window image cost a full frame per present; keeping the client's image
// instead makes the compositor read exactly what the client rendered. The last
// source stays referenced until a later frame that does not use it has been
// flipped, so a client that reuses its buffer after Idle never races us.

const dimensions = (window, pixmap, record) =>
  pixmap.width === window.width && pixmap.height === window.height &&
  (record.xOffset ?? 0) === 0 && (record.yOffset ?? 0) === 0

export const can_sample = (state, window, pixmap, image, record) =>
  state.backend?.renderer?.software !== true &&
  image !== null && image !== undefined && image.imported === true &&
  pixmap !== null && pixmap !== undefined && pixmap.fd >= 0 &&
  dimensions(window, pixmap, record)

// Every attach installs a fresh source record, so the record itself is the
// identity of the pixels a buffer sampled. A window only compares tokens: two
// different buffers must sample the same token before they can agree.
export const source_token = (window) => window?.presentSource ?? null

// The source is drawn in place of the window image with a src rect of exactly
// `window.width x window.height`. Sampling is only exact while the two still
// match: a window that was resized after its last present must fall back to the
// background until the client presents the new size, never stretch or crop a
// stale frame into it.
export const source_image = (window) => {
  const source = window?.presentSource ?? null
  if (source === null) return null
  if (source.width !== window.width || source.height !== window.height) return null
  return source.image
}

const remember_window = (pixmap, window) => {
  if (!(pixmap.presentWindows instanceof Set)) pixmap.presentWindows = new Set()
  pixmap.presentWindows.add(window)
}

const forget_window = (source, window) => {
  if (source?.pixmap?.presentWindows instanceof Set) source.pixmap.presentWindows.delete(window)
}

// A source is drawn in place of the window image; it must not mark the window
// as painted, or dropping the source later would draw an image the client never
// filled — a black rectangle where the menu used to be.
const source_records = (source) => {
  if (source === null || source === undefined) return []
  if (Array.isArray(source.records)) return source.records
  return source.record === null || source.record === undefined ? [] : [source.record]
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
  if (pixmap !== null && pixmap !== undefined) pixmap.presentWindows = new Set()
  for (const window of windows) {
    if (window.presentSource?.pixmap !== pixmap) continue
    sources.push(window.presentSource)
    window.presentSource = null
  }
  return sources
}
