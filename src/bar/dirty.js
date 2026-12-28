const FNV_OFFSET = 2166136261
const FNV_PRIME = 16777619
const NO_GAUGE = 0xffffffff
const NO_ICON = 0
const EMPTY = Object.freeze([])

const mix = (key, value) => Math.imul(key ^ (value >>> 0), FNV_PRIME) >>> 0

const mix_number = (key, value) => mix(key, Math.round((Number(value) || 0) * 1000))

const mix_text = (key, text) => {
  const value = String(text ?? '')
  let mixed = key
  for (let index = 0; index < value.length; index++) mixed = mix(mixed, value.charCodeAt(index))
  return mix(mixed, value.length)
}

const segments_key = (key, segments) => {
  let mixed = mix(key, segments.length)
  for (const segment of segments) mixed = mix_text(mixed, segment.text)
  return mixed
}

const workspaces_key = (key, workspaces) => {
  let mixed = mix(key, workspaces.length)
  for (const workspace of workspaces) {
    mixed = mix_text(mixed, workspace.label)
    mixed = mix(mixed, (workspace.focused ? 1 : 0) | (workspace.urgent ? 2 : 0))
  }
  return mixed
}

const levels_key = (key, levels) => {
  if (levels === null || levels === undefined) return mix(key, 0)
  const sink = levels.sink ?? EMPTY
  const source = levels.source ?? EMPTY
  let mixed = mix(key, 1)
  mixed = mix_number(mixed, sink[0] ?? 0)
  mixed = mix_number(mixed, sink[1] ?? 0)
  mixed = mix_number(mixed, source[0] ?? 0)
  return mix_number(mixed, source[1] ?? 0)
}

const elements_key = (key, elements) => {
  let mixed = mix(key, elements.length)
  for (const element of elements) {
    mixed = mix_text(mixed, element.id)
    mixed = mix_text(mixed, element.text)
    mixed = mix_text(mixed, element.tone)
    mixed = mix_number(mixed, element.level ?? -1)
    mixed = mix_number(mixed, element.badge ?? 0)
    mixed = mix(mixed, element.pulse === true ? 1 : 0)
    mixed = levels_key(mixed, element.levels)
  }
  return mixed
}

const notify_key = (key, notify) => {
  if (notify === null || notify === undefined) return mix(key, 0)
  let mixed = mix(key, 1)
  mixed = mix_text(mixed, notify.text)
  mixed = mix_text(mixed, notify.tone)
  mixed = mix_number(mixed, notify.count)
  mixed = mix_number(mixed, notify.badge)
  mixed = mix(mixed, notify.pulse === true ? 1 : 0)
  mixed = mix_number(mixed, notify.seq ?? -1)
  mixed = mix_text(mixed, notify.latest?.app ?? '')
  return mix_text(mixed, notify.latest?.summary ?? '')
}

const gauges_key = (key, gauges) => {
  let mixed = mix(key, gauges.length)
  for (const gauge of gauges) {
    mixed = mix_text(mixed, gauge.label)
    mixed = mix_number(mixed, gauge.value)
  }
  return mixed
}

const icon_mark = (icon) => {
  if (icon === null || icon === undefined) return NO_ICON
  return mix(mix(icon.width ?? 0, icon.height ?? 0), icon.rgba?.length ?? 0)
}

const icons_key = (key, icons) => {
  let mixed = mix(key, icons.length)
  for (const icon of icons) {
    mixed = mix_text(mixed, icon.key)
    mixed = mix_text(mixed, icon.glyph)
    mixed = mix_text(mixed, icon.tone)
    mixed = mix_text(mixed, icon.tooltip ?? '')
    mixed = mix_text(mixed, icon.title ?? '')
    mixed = mix(mixed, icon_mark(icon.icon))
    mixed = mix(mixed, icon_mark(icon.attention))
    mixed = mix(mixed, icon_mark(icon.overlay))
  }
  return mixed
}

const series_key = (key, series) => {
  let mixed = mix(key, series.length)
  for (const value of series) mixed = mix_number(mixed, value)
  return mixed
}

export const model_key = (model = {}) => {
  let key = FNV_OFFSET
  key = mix_text(key, model.title)
  key = mix_text(key, model.clock)
  key = mix_text(key, model.day)
  key = mix_text(key, model.active_menu)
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
