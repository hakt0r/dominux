// head-model — the per-output scanout records and the legacy scalar aliases
// that keep the single-output path and older helpers reading the primary head.

export const mode_width = (mode) => (mode?.hdisplay > 0 ? mode.hdisplay : mode?.width ?? 0)
export const mode_height = (mode) => (mode?.vdisplay > 0 ? mode.vdisplay : mode?.height ?? 0)

export const active_heads = (backend) => {
  const heads = backend?.heads
  if (!Array.isArray(heads)) return []
  return heads.filter((head) => head.active !== false)
}

export const primary_head = (backend) => {
  const heads = backend?.heads
  if (!Array.isArray(heads) || heads.length === 0) return null
  const active = active_heads(backend)
  return active.find((head) => head.primary === true) ?? active[0] ?? heads[0] ?? null
}

export const anchor_head = (backend) => {
  const active = active_heads(backend)
  return active.find((head) => head.primary === true) ?? active[0] ?? null
}

export const find_head = (backend, key = {}) => {
  const heads = backend?.heads ?? []
  if (key.outputId !== undefined && key.outputId !== null && key.outputId !== 0) {
    const outputId = Number(key.outputId)
    return heads.find((head) => head.outputId === outputId || head.id === outputId) ?? null
  }
  if (key.name !== undefined && key.name !== null) {
    return heads.find((head) => head.name === key.name) ?? null
  }
  if (key.cardIndex !== undefined && key.crtcId > 0) {
    return heads.find((head) => head.cardIndex === key.cardIndex && head.drmCrtcId === key.crtcId) ?? null
  }
  if (key.crtcId > 0) return heads.find((head) => head.drmCrtcId === key.crtcId) ?? null
  if (key.crtc > 0) return heads.find((head) => head.crtc === key.crtc) ?? null
  return null
}

export const head_for_crtc = (backend, cardIndex, crtcId) => {
  if (!(crtcId > 0)) return null
  const heads = active_heads(backend)
  return heads.find((head) => head.drmCrtcId === crtcId && head.cardIndex === cardIndex) ?? null
}

export const multihead_guard = (backend) => {
  if (backend?.multihead === true) return true
  const heads = backend?.heads
  return Array.isArray(heads) && heads.filter((head) => head.active !== false).length > 1
}

export const head_flipping = (head) =>
  head?.flipPending === true ||
  (head?.pendingFlip !== null && head?.pendingFlip !== undefined) ||
  (head?.primeAwait !== null && head?.primeAwait !== undefined) ||
  (head?.primeStaged !== null && head?.primeStaged !== undefined)

export const heads_flipping = (backend) => {
  if (backend === null || backend === undefined) return false
  if (active_heads(backend).some(head_flipping)) return true
  return backend.flipPending === true ||
    (backend.pendingFlip !== null && backend.pendingFlip !== undefined) ||
    (backend.primeAwait !== null && backend.primeAwait !== undefined) ||
    (backend.primeStaged !== null && backend.primeStaged !== undefined)
}

export const head_origin = (backend) => backend?.layoutOrigin ?? { x: 0, y: 0 }

export const head_root_box = (head, origin = { x: 0, y: 0 }) => ({
  x: (head.x ?? 0) - origin.x,
  y: (head.y ?? 0) - origin.y,
  width: head.width ?? 0,
  height: head.height ?? 0,
})

const intersect_box = (left, right) => {
  const x = Math.max(left.x, right.x)
  const y = Math.max(left.y, right.y)
  const right_edge = Math.min(left.x + left.width, right.x + right.width)
  const bottom = Math.min(left.y + left.height, right.y + right.height)
  return right_edge > x && bottom > y ? { x, y, width: right_edge - x, height: bottom - y } : null
}

export const head_local_rects = (head, rects, origin = { x: 0, y: 0 }) => {
  const box = head_root_box(head, origin)
  const local = []
  for (const rect of rects) {
    const part = intersect_box(rect, box)
    if (part === null) continue
    local.push({ x: part.x - box.x, y: part.y - box.y, width: part.width, height: part.height })
  }
  return local
}

export const local_to_root = (head, rect, origin = { x: 0, y: 0 }) => {
  const box = head_root_box(head, origin)
  return { x: box.x + rect.x, y: box.y + rect.y, width: rect.width, height: rect.height }
}

export const full_head_rect = (head) => (head === null || head === undefined
  ? { x: 0, y: 0, width: 0, height: 0 }
  : { x: 0, y: 0, width: head.width, height: head.height })

const ALIASES = [
  'kms', 'drmFd', 'cardPath', 'scanoutImage', 'exportImages', 'exportFbs', 'buffers',
  'scanoutShadow', 'disposeScanout', 'primeMissed', 'primeSources', 'primeFront', 'primeBack',
  'primeFlipTo', 'primeStaged', 'primeAwait', 'primeAwaitAt', 'flipPending', 'flipIndex',
  'flipCount', 'flipFallbacks', 'modeSet', 'nextFrameAt', 'flipIssuedAt', 'frontIndex',
  'scanoutFb', 'lastFlip', 'outputOff', 'cpuScanout', 'firstFrame',
]

const alias_value = (head, key) => {
  if (head === null || head === undefined) return null
  if (key === 'drmFd') return head.cardFd
  if (key === 'cardPath') return head.cardPath
  return head[key] ?? null
}

const set_alias_value = (head, key, value) => {
  if (head === null || head === undefined) return
  if (key === 'drmFd') head.cardFd = value
  else if (key === 'cardPath') head.cardPath = value
  else head[key] = value
}

export const install_aliases = (backend) => {
  if (backend === null || backend === undefined || backend.__headAliases === true) return backend
  Object.defineProperty(backend, '__headAliases', { value: true, enumerable: false })
  for (const key of ALIASES) {
    Object.defineProperty(backend, key, {
      configurable: true,
      enumerable: true,
      get: () => alias_value(primary_head(backend), key),
      set: (value) => set_alias_value(primary_head(backend), key, value),
    })
  }
  return backend
}

export const update_output_records = (state) => {
  const backend = state.backend
  if (backend === null || backend === undefined || !Array.isArray(backend.outputs)) return null
  const heads = backend.heads ?? []
  for (const record of backend.outputs) {
    const head = heads.find((candidate) => candidate.outputId === record.id) ?? null
    if (head !== null && head.active !== false) {
      record.active = true
      record.connected = record.connected !== false
      record.crtc = head.crtc ?? record.crtc
      record.drmCrtcId = head.drmCrtcId
      record.x = head.x ?? 0
      record.y = head.y ?? 0
      record.width = head.width
      record.height = head.height
      record.mmWidth = head.mmWidth ?? record.mmWidth
      record.mmHeight = head.mmHeight ?? record.mmHeight
      record.mode = head.mode
      record.primary = head.primary === true
      continue
    }
    record.active = false
    record.mode = null
    record.width = 0
    record.height = 0
    record.primary = false
  }
  if (backend.display !== undefined && backend.display !== null) backend.display.outputs = backend.outputs
  return null
}

export const sync_primary_flags = (state, preferredId = null) => {
  const backend = state.backend
  const heads = backend?.heads ?? []
  const active = heads.filter((head) => head.active !== false)
  if (active.length === 0) {
    for (const head of heads) head.primary = false
    state.randrPrimary = 0
    return null
  }
  const wanted = preferredId ?? state.randrPrimary ?? null
  const chosen = active.find((head) => head.outputId === wanted) ??
    active.find((head) => head.primary === true) ?? active[0]
  for (const head of heads) head.primary = head === chosen
  state.randrPrimary = chosen.outputId
  return chosen
}
