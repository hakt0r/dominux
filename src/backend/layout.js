// layout — pure multi-head geometry, mode preparation, CRTC allocation and
// hotplug diffing over output records. No I/O, no server state.

import { pick_mode } from './drm.js'

export const has_mode = (mode) =>
  mode !== null && mode !== undefined &&
  (mode.hdisplay ?? 0) > 0 && (mode.vdisplay ?? 0) > 0

const enabled = (output) =>
  output?.active !== false && (output?.width ?? 0) > 0 && (output?.height ?? 0) > 0

const primary_of = (outputs) =>
  outputs.find((output) => output.primary === true && enabled(output)) ?? null

export const layout_bounds = (outputs = []) => {
  const active = outputs.filter(enabled)
  if (active.length === 0) return { x: 0, y: 0, width: 0, height: 0 }
  const left = Math.min(...active.map((output) => output.x ?? 0))
  const top = Math.min(...active.map((output) => output.y ?? 0))
  const right = Math.max(...active.map((output) => (output.x ?? 0) + (output.width ?? 0)))
  const bottom = Math.max(...active.map((output) => (output.y ?? 0) + (output.height ?? 0)))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export const auto_place = (existing = [], size = {}, gap = 0) => {
  const active = existing.filter(enabled)
  const right = active.reduce((max, output) => Math.max(max, (output.x ?? 0) + (output.width ?? 0)), null)
  const primary = primary_of(active)
  return { x: right === null ? 0 : right + gap, y: primary?.y ?? 0 }
}

export const connector_crtc = (connector, resources, used = new Set()) => {
  const candidate = {
    ...connector,
    crtcId: connector?.crtcId > 0 && !used.has(connector.crtcId) ? connector.crtcId : 0,
  }
  return pick_crtc(candidate, resources, used)
}

export const pick_crtc = (connector, resources, used = new Set()) => {
  if (connector?.crtcId > 0) {
    used.add(connector.crtcId)
    return connector.crtcId
  }
  if (connector?.connected !== true) return 0
  const crtcs = resources?.crtcs ?? []
  const mask = connector.encoder?.possibleCrtcs ?? connector.possibleCrtcs ?? 0
  const allowed = crtcs.filter((id, index) => id > 0 && (mask === 0 || (mask & (1 << index)) !== 0))
  const free = allowed.find((id) => !used.has(id)) ?? 0
  if (free > 0) used.add(free)
  return free
}

const order_outputs = (outputs) => [...outputs].sort((left, right) =>
  (left.cardIndex ?? 0) - (right.cardIndex ?? 0) ||
  (left.connectorId ?? 0) - (right.connectorId ?? 0) ||
  String(left.name ?? '').localeCompare(String(right.name ?? '')))

const prepare = (output, pickMode) => {
  const mode = output.connected === true && has_mode(output.mode) ? output.mode : null
  const picked = mode ?? (output.connected === true ? pickMode(output) : null)
  if (!has_mode(picked)) return { ...output, active: false, primary: false }
  return {
    ...output,
    mode: picked,
    width: picked.hdisplay,
    height: picked.vdisplay,
    active: false,
    primary: false,
  }
}

const matches_primary = (record, primaryId) => {
  if (typeof primaryId === 'object') {
    if (primaryId.id !== undefined) return String(primaryId.id) === String(record.id)
    return record.cardIndex === primaryId.cardIndex && record.connectorId === primaryId.connectorId
  }
  return String(record.id) === String(primaryId) || record.name === primaryId
}

const find_primary = (outputs, primaryId) => {
  if (primaryId === null || primaryId === undefined) return outputs[0] ?? null
  return outputs.find((output) => matches_primary(output, primaryId)) ?? outputs[0] ?? null
}

const place_all = (usable, primary) => {
  const updates = new Map()
  if (primary === null) return updates
  const first = { active: true, primary: true, x: 0, y: 0 }
  updates.set(primary, first)
  const placed = [{ ...first, width: primary.width, height: primary.height }]
  for (const output of usable) {
    if (output === primary) continue
    const position = auto_place(placed, { width: output.width, height: output.height })
    updates.set(output, { active: true, primary: false, x: position.x, y: position.y })
    placed.push({ ...position, width: output.width, height: output.height, active: true })
  }
  return updates
}

const apply_updates = (prepared, updates) =>
  prepared.map((output) => {
    const update = updates.get(output)
    return update === undefined ? output : { ...output, ...update }
  })

export const auto_layout = (outputs = [], primaryId = null, pickMode = pick_mode) => {
  const prepared = order_outputs(outputs.map((output) => prepare(output, pickMode)))
  const usable = prepared.filter((output) => output.connected === true && has_mode(output.mode))
  const primary = find_primary(usable, primaryId)
  const updates = place_all(usable, primary)
  const laid = apply_updates(prepared, updates)
  const bounds = layout_bounds(laid)
  return { outputs: laid, bounds, ...bounds }
}

const identity_of = (output) =>
  output.id !== undefined && output.id !== null
    ? `id:${output.id}`
    : `${output.cardIndex ?? 0}:${output.connectorId ?? output.name ?? ''}`

const signature_of = (output) => [
  output.name ?? '',
  output.connectorId ?? '',
  output.cardIndex ?? '',
  output.connected === true ? 1 : 0,
  output.active === true ? 1 : 0,
  output.primary === true ? 1 : 0,
  output.crtc ?? 0,
  output.x ?? 0,
  output.y ?? 0,
  output.width ?? 0,
  output.height ?? 0,
  output.mode?.name ?? '',
  (output.modes ?? []).map((mode) => mode.name ?? `${mode.hdisplay}x${mode.vdisplay}`).join(','),
].join('|')

export const diff_outputs = (oldList = [], newList = []) => {
  const previous = new Map(oldList.map((output) => [identity_of(output), output]))
  const current = new Map(newList.map((output) => [identity_of(output), output]))
  const added = newList.filter((output) => !previous.has(identity_of(output)))
  const removed = oldList.filter((output) => !current.has(identity_of(output)))
  const changed = newList.filter((output) => {
    const before = previous.get(identity_of(output))
    return before !== undefined && signature_of(before) !== signature_of(output)
  })
  return { added, removed, changed }
}
