import { merge_outputs, scope_card, scope_of } from './outputs.js'
import { notify_hotplug } from 'rt:x11/server/ext/randr.js'
import { active_heads, install_aliases, primary_head, sync_primary_flags, update_output_records } from './head-model.js'
import { default_scanout_ops, merge_ops } from './head-scanout.js'
import { advance_hotplug, due_hotplug, hotplug_pending, RESCAN_FALLBACK_MS } from './hotplug.js'
import { randr_serial } from './randr-serial.js'
import { auto_damage_heads, auto_disable_unusable, auto_enable_usable, log_once } from './modeset-auto.js'
import { deactivate_multihead } from './head-mode.js'
import { clamp_pointer, ensure_virtual_root, refresh_view, resize_input_devices } from './head-layout.js'
import { layout_bounds } from './layout.js'
import { carry_damage } from '../server/damage-frame.js'
import { the_error } from '../async.js'
const record_signature = (record) => {
  const active = record.active === true
  return [
    record.cardIndex,
    record.id,
    record.name,
    record.connected ? 1 : 0,
    active ? 1 : 0,
    record.primary ? 1 : 0,
    record.crtc,
    active ? record.x : '',
    active ? record.y : '',
    active ? record.width : 0,
    active ? record.height : 0,
    active ? record.mode?.name ?? '' : '',
    record.modes?.length ?? 0,
  ].join(':')
}
const signature = (records) => records.map(record_signature).sort().join('|')
const log_card_error = (backend, index, error) => {
  if (!(backend.autoLogged instanceof Set)) backend.autoLogged = new Set()
  const key = `rescan:${index}`
  if (backend.autoLogged.has(key)) return
  backend.autoLogged.add(key)
  console.error(`dominux: cannot refresh card${index}: ${error.message}`)
}
const refresh_cards = async (state, cardIndices, ops) => {
  const backend = state.backend
  const cardsByIndex = new Map(backend.drms ?? []), refresh = ops.refresh_drm ?? default_scanout_ops.refresh_drm
  let refreshed = 0
  for (const index of [...cardIndices].sort((left, right) => left - right)) {
    const card = cardsByIndex.get(index)
    if (card == null) continue
    const drm = await Promise.resolve().then(() => refresh(card.drm)).catch(the_error)
    if (drm instanceof Error) {
      log_card_error(backend, index, drm)
      continue
    }
    if (backend.autoLogged instanceof Set) backend.autoLogged.delete(`rescan:${index}`)
    const next = scope_card({ ...card, drm }, scope_of(state.config)) ?? { ...card, drm }
    cardsByIndex.set(index, next)
    refreshed += 1
  }
  backend.drms = new Map(cardsByIndex)
  return { cardsByIndex, refreshed }
}
const clear_disconnected_disabled = (backend, fresh) => {
  if (!(backend.autoDisabled instanceof Set)) return null
  const byId = new Map(fresh.map((record) => [record.id, record]))
  for (const id of [...backend.autoDisabled]) {
    const record = byId.get(id)
    if (record === undefined || record.connected !== true) backend.autoDisabled.delete(id)
  }
  return null
}
const selection_of = (backend) =>
  active_heads(backend).map((head) => ({
    cardIndex: head.cardIndex,
    connectorId: head.connectorId,
    id: head.outputId,
    mode: head.mode,
    crtcId: head.drmCrtcId,
    x: head.x,
    y: head.y,
    primary: head.primary === true,
    active: true,
  }))
const changes_of = (oldOutputs, finalOutputs, disabled) => {
  const oldById = new Map(oldOutputs.map((record) => [record.id, record]))
  const newById = new Map(finalOutputs.map((record) => [record.id, record]))
  const disabledById = new Map(disabled.map((record) => [record.id, record]))
  const added = finalOutputs.filter((record) => !oldById.has(record.id))
  const removed = oldOutputs.filter((record) => !newById.has(record.id)), changed = []
  for (const record of finalOutputs) {
    const before = oldById.get(record.id)
    if (before === undefined) continue
    const snapshot = disabledById.get(record.id)
    if (snapshot !== undefined) {
      changed.push(snapshot)
      if (record.active === true) changed.push(record)
      continue
    }
    if (record_signature(before) === record_signature(record)) continue
    changed.push(record)
  }
  return { added, removed, changed }
}
const rescan_locked = async (state, ops) => {
  const backend = state.backend
  if (backend == null || !Array.isArray(backend.outputs)) return false
  install_aliases(backend)
  const now = typeof ops.now === 'function' ? ops.now() : Date.now(), due = due_hotplug(backend, now)
  const fallbackDue = !hotplug_pending(backend) &&
    (state.randrRescanAt === undefined || now - state.randrRescanAt >= RESCAN_FALLBACK_MS)
  if (!fallbackDue && due.length === 0) return false
  state.randrRescanAt = now
  const drivenIndex = primary_head(backend)?.cardIndex ?? backend.primaryCardIndex ?? 0, cardIndices = new Set()
  if (fallbackDue) cardIndices.add(drivenIndex)
  for (const entry of due) {
    advance_hotplug(backend, entry, now)
    cardIndices.add(entry.cardIndex)
  }
  const { cardsByIndex, refreshed } = await refresh_cards(state, cardIndices, ops)
  if (Array.isArray(backend.hotplugEvents) && backend.hotplugEvents.length > 0) {
    backend.hotplugEvents = backend.hotplugEvents.filter((event) => !cardIndices.has(event.cardIndex))
  }
  backend.hotplugPending = hotplug_pending(backend)
  if (refreshed === 0) return false
  const cards = [...cardsByIndex.values()], scope = scope_of(state.config), fresh = merge_outputs(cards, null, scope)
  clear_disconnected_disabled(backend, fresh)
  const oldOutputs = backend.outputs.map((record) => ({ ...record }))
  const disabled = await auto_disable_unusable(state, fresh, cardsByIndex, drivenIndex, ops)
  const enabled = await auto_enable_usable(state, fresh, cardsByIndex, drivenIndex, ops)
  await deactivate_multihead(state)
  if (active_heads(backend).length === 0) {
    log_once(backend, 'zero-heads', 'dominux: all outputs disconnected; running with no active heads')
  }
  if (disabled.length > 0 || enabled.length > 0) {
    if (backend.multihead === true) backend.needFullCompose = true
    auto_damage_heads(state)
  }
  const finalOutputs = merge_outputs(cards, selection_of(backend), scope)
  const changedTable = signature(oldOutputs) !== signature(finalOutputs)
  if (!changedTable && disabled.length === 0 && enabled.length === 0) return false
  const changes = changes_of(oldOutputs, finalOutputs, disabled)
  backend.outputs.splice(0, backend.outputs.length, ...finalOutputs)
  update_output_records(state)
  if (changes.added.length > 0 || changes.removed.length > 0 || changes.changed.length > 0) {
    notify_hotplug(state, changes)
  }
  return changedTable || disabled.length > 0 || enabled.length > 0
}
export const randr_rescan = (state, overrides = {}) =>
  randr_serial(state, () => rescan_locked(state, merge_ops(overrides)))
export const randr_primary = (state, id) => {
  const backend = state.backend
  if (backend == null) return null
  if (!(id > 0)) {
    for (const head of backend.heads ?? []) head.primary = false
    state.randrPrimary = 0
    update_output_records(state)
    return null
  }
  sync_primary_flags(state, id)
  update_output_records(state)
  return null
}
const layout_size = (backend) => {
  const heads = active_heads(backend)
  const bounds = layout_bounds(
    heads.map((head) => ({
      x: head.x ?? 0,
      y: head.y ?? 0,
      width: head.width ?? 0,
      height: head.height ?? 0,
      active: true,
    })),
  )
  return { width: Math.max(1, bounds.width), height: Math.max(1, bounds.height) }
}
export const randr_resize = (state, size) => {
  const backend = state.backend
  if (backend == null) return false
  const layout = layout_size(backend), width = Math.max(layout.width, Math.trunc(Number(size?.width) || 0))
  const height = Math.max(layout.height, Math.trunc(Number(size?.height) || 0))
  if (width === state.screen.width && height === state.screen.height) return false
  state.screen.width = width
  state.screen.height = height
  if (width > layout.width && Number(size?.mmWidth) > 0) state.screen.mmWidth = Math.trunc(size.mmWidth)
  if (height > layout.height && Number(size?.mmHeight) > 0) state.screen.mmHeight = Math.trunc(size.mmHeight)
  const root = state.resources.get(state.screen.root)
  if (root != null) {
    root.width = width
    root.height = height
  }
  clamp_pointer(state)
  resize_input_devices(state, width, height)
  refresh_view(state)
  if (backend.multihead === true) ensure_virtual_root(state)
  backend.wallpaperDirty = true
  backend.sceneBoxes = null
  backend.sceneScratch = null
  carry_damage(state, [{ x: 0, y: 0, width, height }])
  state.flushRequested = true
  return true
}
