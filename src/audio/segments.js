export const split_segments = (bytes, ancillaries, copy = false) => {
  const slice = copy ? (start, end) => bytes.slice(start, end) : (start, end) => bytes.subarray(start, end)
  const anchors = [...(ancillaries ?? [])]
    .filter((entry) => entry.offset >= 0 && entry.offset < bytes.length && entry.fds.length > 0)
    .sort((left, right) => left.offset - right.offset)
  const segments = []
  let cursor = 0
  for (const anchor of anchors) {
    if (anchor.offset < cursor) continue
    if (anchor.offset > cursor) segments.push({ bytes: slice(cursor, anchor.offset), fds: [] })
    const next = anchors.find((entry) => entry.offset > anchor.offset)?.offset ?? bytes.length
    const end = Math.max(next, anchor.offset + 1)
    segments.push({ bytes: slice(anchor.offset, end), fds: anchor.fds })
    cursor = end
  }
  if (cursor < bytes.length) segments.push({ bytes: slice(cursor), fds: [] })
  return segments
}
