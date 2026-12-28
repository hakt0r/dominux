const FNV_OFFSET = 2166136261, FNV_PRIME = 16777619, NO_GAUGE = 0xffffffff, NO_ICON = 0, EMPTY = Object.freeze([])
const mix = (key, value) => Math.imul(key ^ (value >>> 0), FNV_PRIME) >>> 0
const mix_number = (key, value) => mix(key, Math.round((Number(value) || 0) * 1000))
const mix_text = (key, text) => {
  const value = String(text ?? '')
  let mixed = key
  for (let index = 0; index < value.length; index++) mixed = mix(mixed, value.charCodeAt(index))
  return mix(mixed, value.length)
}
const fold = (key, list, visit) => {
  let mixed = mix(key, list.length)
  for (const entry of list) mixed = visit(mixed, entry)
  return mixed
}
const segments_key = (key, segments) => fold(key, segments, (mixed, segment) => mix_text(mixed, segment.text))
const workspaces_key = (key, workspaces) =>
  fold(
    key,
    workspaces,
    (mixed, workspace) =>
      mix(mix_text(mixed, workspace.label), (workspace.focused ? 1 : 0) | (workspace.urgent ? 2 : 0)),
  )
const levels_key = (key, levels) => {
  if (levels === null || levels === undefined) return mix(key, 0)
  const sink = levels.sink ?? EMPTY, source = levels.source ?? EMPTY
  let mixed = mix(key, 1)
  for (const value of [sink[0] ?? 0, sink[1] ?? 0, source[0] ?? 0, source[1] ?? 0]) mixed = mix_number(mixed, value)
  return mixed
}
const elements_key = (key, elements) =>
  fold(key, elements, (mixed, element) => {
    mixed = mix_text(mix_text(mix_text(mixed, element.id), element.text), element.tone)
    mixed = mix_number(mix_number(mixed, element.level ?? -1), element.badge ?? 0)
    return levels_key(mix(mixed, element.pulse === true ? 1 : 0), element.levels)
  })
const notify_key = (key, notify) => {
  if (notify === null || notify === undefined) return mix(key, 0)
  let mixed = mix_text(mix_text(mix(key, 1), notify.text), notify.tone)
  mixed = mix_number(mix_number(mixed, notify.count), notify.badge)
  mixed = mix(mixed, notify.pulse === true ? 1 : 0)
  mixed = mix_number(mixed, notify.seq ?? -1)
  return mix_text(mix_text(mixed, notify.latest?.app ?? ''), notify.latest?.summary ?? '')
}
const gauges_key = (key, gauges) =>
  fold(key, gauges, (mixed, gauge) => mix_number(mix_text(mixed, gauge.label), gauge.value))
const icon_mark = (icon) =>
  icon === null || icon === undefined ? NO_ICON : mix(mix(icon.width ?? 0, icon.height ?? 0), icon.rgba?.length ?? 0)
const icons_key = (key, icons) =>
  fold(key, icons, (mixed, icon) => {
    mixed = mix_text(mix_text(mix_text(mix_text(mixed, icon.key), icon.glyph), icon.tone), icon.tooltip ?? '')
    mixed = mix_text(mixed, icon.title ?? '')
    return mix(mix(mix(mixed, icon_mark(icon.icon)), icon_mark(icon.attention)), icon_mark(icon.overlay))
  })
const series_key = (key, series) => fold(key, series, (mixed, value) => mix_number(mixed, value))
export const model_key = (model = {}) => {
  let key = FNV_OFFSET
  key = mix_text(mix_text(mix_text(mix_text(key, model.title), model.clock), model.day), model.active_menu)
  key = mix(key, Number.isInteger(model.hover_gauge) ? model.hover_gauge : NO_GAUGE)
  key = mix_text(key, model.hover_icon ?? '')
  key = segments_key(key, model.left ?? EMPTY)
  key = workspaces_key(key, model.workspaces ?? EMPTY)
  key = elements_key(key, model.elements ?? EMPTY)
  key = notify_key(key, model.notify ?? null)
  key = gauges_key(key, model.gauges ?? EMPTY)
  key = icons_key(key, model.icons ?? EMPTY)
  return series_key(key, model.series ?? EMPTY)
}
