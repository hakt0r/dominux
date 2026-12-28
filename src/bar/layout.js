import { GLYPH_HEIGHT } from '../backend/font8x8.js'
import { status_metrics } from '../tray/metrics.js'
import { text_width } from './bitmap.js'
import { gauge_centers, gauge_zone } from './geometry.js'
const BAR_MAX = 5, HISTORY_WIDTH = 256
const CLOCK_INSET = 20
const NOTIFY_GLYPH = '󰂚'
const AUDIO_GRAPH_WIDTH = 52
const metrics_of = (text, scale) =>
  text ?? { line_height: GLYPH_HEIGHT * scale, width: (value) => text_width(value, scale) }
export const left_gap = (line_height) => Math.max(2, Math.round(line_height * 0.18))
const width_of_segments = (segments, painter) =>
  segments.reduce((total, segment) => total + painter.width(segment.text), 0)
const width_of_workspaces = (workspaces, painter, gap) =>
  workspaces.reduce((total, workspace) => total + painter.width(workspace.label) + gap, 0) + gap + painter.width('|') +
  gap
const measure_left = (model, painter, left_start) => {
  const workspaces = model.workspaces ?? [], segments = model.left ?? []
  if (workspaces.length === 0) return left_start + width_of_segments(segments, painter)
  const gap = left_gap(painter.line_height)
  return left_start + width_of_workspaces(workspaces, painter, gap) + width_of_segments(segments, painter)
}
const clock_of = (model, painter, history_width, scale) => {
  const wide = `${model.day ?? ''} ${model.clock ?? ''}`.trim()
  return painter.width(wide) <= Math.max(0, BAR_MAX + history_width - Math.round(CLOCK_INSET * scale))
    ? wide
    : String(model.clock ?? '')
}
const audio_of = (slots, y, line_height, scale) => {
  const slot = slots.find((entry) => entry.id === 'audio') ?? null
  if (slot === null) return null
  const width = Math.min(slot.width, Math.round(AUDIO_GRAPH_WIDTH * scale))
  return width <= 0 ? null : { x: slot.x + Math.round((slot.width - width) / 2), y, width, height: line_height }
}
export const bar_layout = ({ width, height, model = {}, scale = 1, tray = true, dock_width = 0, text = null }) => {
  const painter = metrics_of(text, scale),
    line_height = painter.line_height,
    pad = Math.max(3, Math.round(height * 0.16))
  const y = Math.max(0, Math.floor((height - line_height) / 2)), gap = Math.max(4, Math.round(line_height * 0.35))
  const right_limit = width - pad, elements = tray ? (model.elements ?? []) : [], slots = []
  let cursor = right_limit
  for (let index = elements.length - 1; index >= 0; index--) {
    const element = elements[index], element_width = painter.width(element.text), x = cursor - element_width
    if (x < pad) break
    slots.unshift({
      id: element.id,
      text: element.text,
      tone: element.tone,
      level: element.level ?? null,
      badge: element.badge ?? 0,
      x,
      width: element_width,
    })
    cursor = x - gap
  }
  const providers_left = cursor,
    band_right = elements.length === 0 ? providers_left : Math.max(pad, providers_left - pad)
  const dock_box = tray && dock_width > 0
    ? {
      x: Math.max(0, band_right - Math.round(dock_width)),
      width: Math.max(0, Math.min(Math.round(dock_width), band_right)),
    }
    : { x: band_right, width: 0 }
  const metrics = status_metrics({ height, dockWidth: dock_box.width })
  const dock = {
    ...dock_box,
    slot_size: metrics.dock_slot,
    gap: metrics.dock_gap,
    capacity: dock_box.width > 0 ? metrics.dock_capacity : 0,
  }
  cursor = dock.width > 0 ? dock.x - pad : band_right
  const icons = tray ? (model.icons ?? []) : [], icon_size = metrics.icon_size, icon_gap = metrics.icon_gap
  const icon_width = icons.length === 0 ? 0 : icons.length * icon_size + (icons.length - 1) * icon_gap,
    sni_x = Math.max(pad, cursor - icon_width)
  const sni = {
    x: sni_x,
    width: icons.length === 0 ? 0 : Math.max(0, cursor - sni_x),
    size: icon_size,
    y: Math.max(0, Math.floor((height - icon_size) / 2)),
    slots: icons.map((entry, index) => ({
      key: String(entry.key ?? ''),
      x: sni_x + index * (icon_size + icon_gap),
      size: icon_size,
    })),
  }
  if (sni.width > 0) cursor = sni.x - pad
  const title_right = Math.max(pad, cursor - pad),
    left_start = pad,
    left_end = Math.min(title_right, measure_left(model, painter, left_start))
  const notify_size = Math.max(line_height, painter.width(NOTIFY_GLYPH))
  const notify = model.notify === null || model.notify === undefined
    ? null
    : { x: Math.min(left_end + gap, title_right), y, size: notify_size, width: notify_size }
  const history_x = (notify === null ? left_end : notify.x + notify.width) + gap,
    room = Math.max(0, title_right - history_x)
  const history_width = room <= BAR_MAX ? 0 : Math.min(HISTORY_WIDTH, Math.floor(room - BAR_MAX))
  const graph_width = history_width === 0 ? 0 : history_width + BAR_MAX, graph_right = history_x + graph_width
  const gauges = tray ? (model.gauges ?? []) : [],
    gauge_left = gauges.length === 0 ? graph_right : Math.min(title_right, graph_right + gap)
  const gauge_right = gauge_left + gauge_zone(gauges.length, height)
  const gauge_slots = gauge_centers(gauges.length, height, gauge_right).map((slot, index) => ({
    ...slot,
    label: gauges[index].label,
    title: gauges[index].title ?? gauges[index].label,
  }))
  const title_left = Math.max(left_end, gauges.length === 0 ? graph_right : gauge_right) + gap
  const clock = history_width === 0 ? '' : clock_of(model, painter, history_width, scale)
  return {
    pad,
    y,
    line_height,
    left_start,
    right_limit,
    left_end,
    title_left,
    title_right,
    history_x,
    history_width,
    history_limit: history_width === 0 ? 0 : BAR_MAX + history_width,
    clock,
    clock_x: history_x + Math.round(CLOCK_INSET * scale),
    clock_width: painter.width(clock),
    notify,
    dock,
    sni,
    slots,
    providers_left,
    gauge_left,
    gauge_right,
    gauge_slots,
    audio: audio_of(slots, y, line_height, scale),
  }
}
