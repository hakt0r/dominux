import { GLYPH_HEIGHT } from '../backend/font8x8.js'
import { status_metrics } from '../tray/metrics.js'
import { text_width } from './bitmap.js'
import { gauge_centers, gauge_zone, notify_ring_reach, provider_ring_reach } from './geometry.js'
const BAR_MAX = 5, HISTORY_WIDTH = 256
export const NOTIFY_GLYPH = '󰂚'
const AUDIO_GRAPH_WIDTH = 52
const LEFT_ELEMENTS = Object.freeze(['account'])
const GRID_RATIO = 1 / 6, CLUSTER_RATIO = 1 / 3, DIVIDER_RATIO = 0.04
const TITLE_RESERVE_RATIO = 3, GRAPH_MIN_COLUMNS = 32
const metrics_of = (text, scale) =>
  text ?? { line_height: GLYPH_HEIGHT * scale, width: (value) => text_width(value, scale) }
const width_of_segments = (segments, painter) =>
  segments.reduce((total, segment) => total + painter.width(segment.text), 0)
const slot_of = (element, x, width) => ({
  id: element.id,
  text: element.text,
  tone: element.tone,
  level: element.level ?? null,
  badge: element.badge ?? 0,
  x,
  width,
})
const place_left_elements = (elements, pad, gap, painter, right_limit) => {
  const slots = []
  let cursor = pad
  for (const element of elements) {
    const width = painter.width(element.text), slot = slot_of(element, cursor, width)
    if (slot.x + width > right_limit) break
    slots.push(slot)
    cursor += width + gap
  }
  return { slots, next: slots.length === 0 ? pad : cursor }
}
const place_right_elements = (elements, right_limit, gap, painter, pad) => {
  const slots = []
  let cursor = right_limit
  for (let index = elements.length - 1; index >= 0; index--) {
    const element = elements[index], width = painter.width(element.text), x = cursor - width
    if (x < pad) break
    slots.unshift(slot_of(element, x, width))
    cursor = x - gap
  }
  return slots
}
const left_block = ({ model, painter, start, gap, height }) => {
  const identity_width = width_of_segments(model.left ?? [], painter)
  const identity_end = start + identity_width, workspaces = model.workspaces ?? []
  if (workspaces.length === 0) {
    return { identity_x: start, identity_end, left_end: identity_end, divider_x: 0, divider_width: 0, workspaces_x: 0 }
  }
  const divider_width = Math.max(1, Math.round(height * DIVIDER_RATIO))
  const divider_x = identity_end + gap, workspaces_x = divider_x + divider_width + gap
  const labels_width = workspaces.reduce((total, workspace) => total + painter.width(workspace.label), 0)
  const workspaces_width = labels_width + gap * Math.max(0, workspaces.length - 1)
  return {
    identity_x: start,
    identity_end,
    divider_x,
    divider_width,
    workspaces_x,
    workspaces_gap: gap,
    left_end: workspaces_x + workspaces_width,
  }
}
const choose_clock = ({ full, short, full_width, short_width, available, gap, reserve }) => {
  if (short === '') return { clock: '', width: 0 }
  if (full !== '' && full_width + gap + reserve <= available) return { clock: full, width: full_width }
  if (short_width + gap + reserve <= available) return { clock: short, width: short_width }
  return { clock: '', width: 0 }
}
const audio_of = (slots, y, line_height, scale) => {
  const slot = slots.find((entry) => entry.id === 'audio') ?? null
  if (slot === null) return null
  const width = Math.min(slot.width, Math.round(AUDIO_GRAPH_WIDTH * scale))
  return width <= 0 ? null : { x: slot.x + Math.round((slot.width - width) / 2), y, width, height: line_height }
}
const notify_box = ({ model, painter, right_limit, pad, line_height, height }) => {
  if (model.notify === null || model.notify === undefined) return null
  const size = Math.max(line_height, painter.width(NOTIFY_GLYPH))
  const badge = Number(model.notify.badge) > 0 ? String(model.notify.badge) : ''
  const badge_width = badge === '' ? 0 : painter.width(badge)
  const extent = Math.max(notify_ring_reach(size, height), size / 2 + badge_width)
  const x = Math.max(pad, Math.floor(right_limit - extent - size / 2))
  const y = Math.max(0, Math.floor((height - size) / 2))
  return { x, y, size, width: size + badge_width }
}
const dock_slots = (max, count, height) => {
  if (max <= 0 || count === null || count === undefined) return max
  const metrics = status_metrics({ height, dockWidth: max })
  const slots = Math.max(0, Math.min(Math.trunc(Number(count) || 0), Math.floor(max / metrics.dock_slot)))
  return slots === 0 ? 0 : Math.min(max, slots * metrics.dock_slot)
}
const right_cluster = ({
  model,
  right_elements,
  painter,
  right_limit,
  provider_gap,
  pad,
  dock_max,
  dock_count,
  height,
  line_height,
  ring_inset,
  cluster_gap,
}) => {
  const notify = notify_box({ model, painter, right_limit, pad, line_height, height })
  const providers_right = notify === null
    ? Math.max(pad, right_limit - ring_inset)
    : Math.max(pad, notify.x - provider_gap)
  const right_slots = place_right_elements(right_elements, providers_right, provider_gap, painter, pad)
  const providers_left = right_slots.length === 0 ? (notify === null ? right_limit : notify.x) : right_slots[0].x
  const dock_room = Math.max(0, providers_left - cluster_gap - pad)
  const dock_width = Math.min(dock_slots(dock_max, dock_count, height), dock_room)
  const dock_x = dock_width === 0 ? providers_left : Math.max(pad, providers_left - cluster_gap - dock_width)
  return { notify, right_slots, providers_left, providers_right, dock: { x: dock_x, width: dock_width } }
}
export const bar_layout = (
  { width, height, model = {}, scale = 1, tray = true, dock_width = 0, dock_count = null, text = null },
) => {
  const painter = metrics_of(text, scale), line_height = painter.line_height
  const gap = Math.max(2, Math.round(height * GRID_RATIO))
  const cluster_gap = Math.max(gap, Math.round(height * CLUSTER_RATIO))
  const pad = gap, y = Math.max(0, Math.floor((height - line_height) / 2)), right_limit = width - pad
  const elements = tray ? model.elements ?? [] : []
  const left_elements = elements.filter((element) => LEFT_ELEMENTS.includes(element.id))
  const right_elements = elements.filter((element) => !LEFT_ELEMENTS.includes(element.id))
  const left_placed = place_left_elements(left_elements, pad, gap, painter, right_limit)
  const left = left_block({ model, painter, start: left_placed.next, gap, height })
  const space_width = painter.width(' ')
  const advance = Number.isFinite(space_width) && space_width > 0 ? space_width : line_height / 2
  const has_ring = right_elements.some((element) => element.level !== null && element.level !== undefined)
  const ring_inset = has_ring ? Math.max(0, Math.ceil(provider_ring_reach(height) - advance / 2)) : 0
  const provider_gap = cluster_gap + gap
  const dock_max = tray ? Math.max(0, Math.round(dock_width)) : 0
  const cluster = right_cluster({
    model,
    right_elements,
    painter,
    right_limit,
    provider_gap,
    pad,
    dock_max,
    dock_count,
    height,
    line_height,
    ring_inset,
    cluster_gap,
  })
  const { notify, right_slots, providers_left, providers_right, dock: dock_box } = cluster
  const slots = [...left_placed.slots, ...right_slots]
  const metrics = status_metrics({ height, dockWidth: dock_box.width })
  const dock = {
    ...dock_box,
    slot_size: metrics.dock_slot,
    gap: metrics.dock_gap,
    capacity: dock_box.width > 0 ? metrics.dock_capacity : 0,
  }
  const icons = tray ? model.icons ?? [] : []
  const icon_size = metrics.icon_size, icon_gap = metrics.icon_gap
  const icon_width = icons.length === 0 ? 0 : icons.length * icon_size + (icons.length - 1) * icon_gap
  const sni_base = dock.width > 0 ? dock.x : providers_left
  const sni_cursor = sni_base - (icons.length === 0 ? 0 : gap)
  const sni_x = Math.max(pad, sni_cursor - icon_width)
  const sni = {
    x: sni_x,
    width: icons.length === 0 ? 0 : Math.max(0, sni_cursor - sni_x),
    size: icon_size,
    y: Math.max(0, Math.floor((height - icon_size) / 2)),
    slots: icons.map((entry, index) => ({
      key: String(entry.key ?? ''),
      x: sni_x + index * (icon_size + icon_gap),
      size: icon_size,
    })),
  }
  const has_tray = notify !== null || right_slots.length > 0 || dock.width > 0 || icons.length > 0
  const right_tray_left = icons.length > 0
    ? Math.min(sni.x, sni_base)
    : dock.width > 0
    ? dock.x
    : providers_left
  const monitor_right = has_tray ? Math.max(pad, right_tray_left - cluster_gap) : right_limit
  const title_left = left.left_end + cluster_gap
  const gauges = tray ? model.gauges ?? [] : []
  const gauge_zone_width = gauge_zone(gauges.length, height)
  const gauge_right = monitor_right
  const gauge_left = gauge_right - gauge_zone_width
  const gauge_slots = gauge_centers(gauges.length, height, gauge_left).map((slot, index) => ({
    ...slot,
    label: gauges[index].label,
    title: gauges[index].title ?? gauges[index].label,
  }))
  const cursor = gauge_zone_width > 0 ? gauge_left - gap : monitor_right
  const clock_full = `${model.day ?? ''} ${model.clock ?? ''}`.trim()
  const clock_short = String(model.clock ?? '')
  const available = Math.max(0, cursor - title_left)
  const title_reserve = Math.min(available, Math.max(BAR_MAX, Math.round(height * TITLE_RESERVE_RATIO)))
  const graph_min = BAR_MAX + GRAPH_MIN_COLUMNS
  const clock = choose_clock({
    full: clock_full,
    short: clock_short,
    full_width: painter.width(clock_full),
    short_width: painter.width(clock_short),
    available: Math.max(0, available - title_reserve),
    gap,
    reserve: graph_min,
  })
  const clock_width = clock.width
  const clock_x = clock_width > 0 ? cursor - clock_width : 0
  const history_cursor = clock_width > 0 ? clock_x - gap : cursor
  const history_room = Math.max(0, history_cursor - title_left)
  const graph_room = Math.max(0, history_room - title_reserve)
  const history_width = graph_room <= BAR_MAX ? 0 : Math.min(HISTORY_WIDTH, Math.floor(graph_room - BAR_MAX))
  const graph_width = history_width === 0 ? 0 : BAR_MAX + history_width
  const history_x = history_width === 0 ? history_cursor : history_cursor - graph_width
  const monitor_left = history_width > 0
    ? history_x
    : clock_width > 0
    ? clock_x
    : gauge_zone_width > 0
    ? gauge_left
    : monitor_right
  const has_monitor = history_width > 0 || clock_width > 0 || gauge_zone_width > 0
  const title_right = Math.max(
    title_left,
    has_monitor ? monitor_left - cluster_gap : has_tray ? right_tray_left - cluster_gap : right_limit,
  )
  return {
    pad,
    gap,
    cluster_gap,
    y,
    line_height,
    left_start: pad,
    identity_x: left.identity_x,
    identity_end: left.identity_end,
    divider_x: left.divider_x,
    divider_width: left.divider_width,
    workspaces_x: left.workspaces_x,
    workspaces_gap: left.workspaces_gap ?? gap,
    left_end: left.left_end,
    right_limit,
    providers_right,
    title_left,
    title_right,
    history_x,
    history_width,
    history_limit: graph_width,
    clock: clock.clock,
    clock_x,
    clock_width,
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
