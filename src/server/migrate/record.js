const bytes_of = (value) => (value instanceof Uint8Array ? new Uint8Array(value) : null)
const clone_key = (value) => (typeof value === 'object' && value !== null ? JSON.stringify(value) : value)
const clone_plain = (value) => {
  if (value instanceof Uint8Array) return new Uint8Array(value)
  if (Array.isArray(value)) return value.map(clone_plain)
  if (value instanceof Map) return [...value].map(([key, item]) => [clone_key(key), clone_plain(item)])
  if (value instanceof Set) return [...value].map(clone_plain)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => typeof item !== 'function').map((
      [key, item],
    ) => [key, clone_plain(item)]),
  )
}
const attributes_of = (attributes) => ({
  ...clone_plain({ ...attributes, eventMasks: undefined }),
  eventMasks: [...(attributes?.eventMasks ?? new Map())],
})
const properties_of = (properties) =>
  [...(properties ?? new Map())].map(([atom, property]) => [atom, {
    type: property.type,
    format: property.format,
    data: bytes_of(property.data),
  }])
const window_payload = (record) => ({
  parent: record.parent,
  children: [...(record.children ?? [])],
  x: record.x,
  y: record.y,
  width: record.width,
  height: record.height,
  borderWidth: record.borderWidth,
  depth: record.depth,
  class: record.class,
  visual: record.visual,
  mapped: record.mapped === true,
  attributes: attributes_of(record.attributes),
  properties: properties_of(record.properties),
  redirect: clone_plain(record.redirect ?? null),
  painted: record.painted === true,
  backingPixmap: record.backingPixmap ?? 0,
})
const damage_payload = (record) => ({
  drawable: record.drawable,
  rects: clone_plain(record.rects ?? []),
  level: record.level ?? 0,
  notify: record.notify !== false,
})
const payload_of = (record, pixels) => {
  switch (record.type) {
    case 'window':
      return window_payload(record)
    case 'pixmap':
      return {
        depth: record.depth,
        width: record.width,
        height: record.height,
        drawable: typeof record.drawable === 'number' ? record.drawable : null,
        pixels: bytes_of(pixels?.get(record.id) ?? null),
        bitmap: bytes_of(record.bitmap),
      }
    case 'gc':
      return { depth: record.depth, values: clone_plain(record.values ?? {}) }
    case 'colormap':
      return { screen: record.screen, visual: record.visual, entries: [...(record.entries ?? new Map())] }
    case 'cursor':
      return clone_plain(record)
    case 'font':
      return { name: record.name ?? '' }
    case 'picture':
      return {
        drawable: record.drawable,
        format: record.format,
        values: clone_plain(record.values ?? {}),
        source: clone_plain(record.source ?? null),
      }
    case 'glyphset':
      return {
        format: record.format,
        glyphs: [...(record.glyphs ?? new Map())].map(([code, glyph]) => [code, clone_plain(glyph)]),
      }
    case 'region':
      return { rectangles: clone_plain(record.rectangles ?? []) }
    case 'damage':
      return damage_payload(record)
    case 'counter':
      return {
        value: record.value ?? 0,
        system: record.system === true,
        name: record.name ?? null,
        resolution: record.resolution ?? 1,
      }
    case 'fence':
      return { drawable: record.drawable, triggered: record.triggered === true }
    case 'segment':
      return { kind: record.kind ?? null, readOnly: record.readOnly === true }
    default:
      return clone_plain(record)
  }
}
export const snapshot_record = (record, pixels) => ({
  id: record.id,
  type: record.type,
  owner: record.owner ?? 0,
  payload: payload_of(record, pixels),
})
const restore_window = (data, base) => ({
  ...base,
  parent: data.parent,
  children: [...data.children],
  x: data.x,
  y: data.y,
  width: data.width,
  height: data.height,
  borderWidth: data.borderWidth,
  depth: data.depth,
  class: data.class,
  visual: data.visual,
  mapped: data.mapped === true,
  attributes: { ...data.attributes, eventMasks: new Map(data.attributes.eventMasks ?? []) },
  properties: new Map((data.properties ?? []).map(([atom, property]) => [atom, {
    type: property.type,
    format: property.format,
    data: bytes_of(property.data) ?? new Uint8Array(0),
  }])),
  redirect: data.redirect ?? null,
  painted: data.painted === true,
  backingPixmap: data.backingPixmap ?? 0,
  image: null,
  backgroundSource: null,
})
const restore_pixmap = (data, base) => {
  const record = {
    ...base,
    depth: data.depth,
    width: data.width,
    height: data.height,
    drawable: data.drawable ?? true,
    backend: null,
    image: null,
  }
  if (data.bitmap instanceof Uint8Array) record.bitmap = data.bitmap
  return record
}
const restore_generic = (data, base) => ({ ...clone_plain(data), ...base })
export const restore_record = ({ id, type, owner, payload }) => {
  const base = { type, id, owner }
  switch (type) {
    case 'window':
      return restore_window(payload, base)
    case 'pixmap':
      return restore_pixmap(payload, base)
    case 'gc':
      return { ...base, depth: payload.depth, values: clone_plain(payload.values) }
    case 'colormap':
      return { ...base, screen: payload.screen, visual: payload.visual, entries: new Map(payload.entries ?? []) }
    case 'cursor':
      return { ...clone_plain(payload), ...base }
    case 'font':
      return { ...base, name: payload.name ?? '' }
    case 'picture':
      return { ...base, ...clone_plain(payload), release: null }
    case 'glyphset':
      return { ...base, format: payload.format, glyphs: new Map(payload.glyphs ?? []) }
    case 'region':
      return { ...base, rectangles: clone_plain(payload.rectangles ?? []) }
    case 'damage':
      return { ...base, ...damage_payload(payload), rects: clone_plain(payload.rects ?? []) }
    case 'counter':
      return {
        ...base,
        value: payload.value ?? 0,
        system: payload.system === true,
        name: payload.name ?? null,
        resolution: payload.resolution ?? 1,
        triggers: new Set(),
      }
    case 'fence':
      return { ...base, drawable: payload.drawable, triggered: payload.triggered === true }
    case 'segment':
      return { ...base, kind: payload.kind, readOnly: payload.readOnly === true }
    default:
      return restore_generic(payload, base)
  }
}
export { clone_plain }
