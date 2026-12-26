// modeset-auto — hotplug auto-enable of newly usable connectors and
// auto-disable of heads whose connector vanished or became unusable.

import { auto_place, connector_crtc, has_mode } from './layout.js'
import { pick_mode } from './drm.js'
import {
  active_heads,
  head_origin,
  head_root_box,
  mode_height,
  mode_width,
  sync_primary_flags,
  update_output_records,
} from './head-model.js'
import { relayout_screen } from './head-layout.js'
import { attach_head, destroy_head_mode, release_scanout } from './head-scanout.js'
import { cancel_head_pending } from './head-flip.js'
import { activate_multihead } from './head-mode.js'
import { carry_damage } from '../server/damage-frame.js'

const the_error = (error) => error

export const log_once = (backend, key, message) => {
  if (!(backend.autoLogged instanceof Set)) backend.autoLogged = new Set()
  if (backend.autoLogged.has(key)) return
  backend.autoLogged.add(key)
  console.error(message)
}

const clear_log = (backend, key) => {
  if (backend.autoLogged instanceof Set) backend.autoLogged.delete(key)
}

const connector_of = (card, connectorId) =>
  (card?.drm?.connectors ?? []).find((connector) => connector.id === connectorId) ?? null

const connector_usable = (connector) =>
  connector !== null && connector.connected === true && has_mode(pick_mode(connector))

const record_key = (record) => `${record.cardIndex}:${record.connectorId}`

const fresh_index = (outputs) => {
  const map = new Map()
  for (const record of outputs ?? []) map.set(record_key(record), record)
  return map
}

const head_snapshot = (head, oldOutput, fresh) => ({
  ...(oldOutput ?? {}),
  id: head.outputId,
  name: oldOutput?.name ?? head.name,
  cardIndex: head.cardIndex,
  connectorId: head.connectorId,
  crtc: oldOutput?.crtc ?? head.crtc,
  drmCrtcId: oldOutput?.drmCrtcId ?? head.drmCrtcId,
  x: head.x,
  y: head.y,
  mmWidth: oldOutput?.mmWidth ?? head.mmWidth,
  mmHeight: oldOutput?.mmHeight ?? head.mmHeight,
  connected: fresh?.connected === true,
  active: false,
  primary: false,
  mode: null,
  width: 0,
  height: 0,
})

const remove_head = async (state, head, card, fresh, oldOutput, ops) => {
  const backend = state.backend
  const fd = card?.drm?.fd ?? head.cardFd
  const disabled = await Promise.resolve().then(() => ops.disable_crtc(fd, {
    crtcId: head.drmCrtcId,
    connectors: [head.connectorId],
  })).catch(the_error)
  if (disabled instanceof Error) {
    log_once(backend, `disable:${head.outputId}`,
      `dominux: cannot disable ${head.name}: ${disabled.message}`)
  }
  await cancel_head_pending(state, head).catch(the_error)
  const modeId = head.modeId
  head.active = false
  head.outputOff = true
  head.modeSet = false
  head.primary = false
  head.flipPending = false
  head.flipIndex = null
  head.primeFlipTo = null
  head.primeAwait = null
  head.primeStaged = null
  head.firstFrame = true
  head.residualDamage = []
  head.frameKey = null
  await release_scanout(backend, head, ops).catch(the_error)
  await destroy_head_mode(backend, fd, modeId, ops)
  head.modeId = 0
  const index = backend.heads.indexOf(head)
  if (index >= 0) backend.heads.splice(index, 1)
  if (backend.autoDisabled instanceof Set) backend.autoDisabled.delete(head.outputId)
  return head_snapshot(head, oldOutput, fresh)
}

const prune_inactive = (state, card, drivenIndex) => {
  const backend = state.backend
  for (let index = backend.heads.length - 1; index >= 0; index--) {
    const head = backend.heads[index]
    if (head.active !== false || head.cardIndex !== drivenIndex) continue
    if (connector_usable(connector_of(card, head.connectorId))) continue
    backend.heads.splice(index, 1)
    if (backend.autoDisabled instanceof Set) backend.autoDisabled.delete(head.outputId)
  }
  return null
}

const damage_remaining = (state) => {
  const backend = state.backend
  const origin = head_origin(backend)
  for (const head of active_heads(backend)) carry_damage(state, [head_root_box(head, origin)])
  return null
}

export const auto_disable_unusable = async (state, freshOutputs, cardsByIndex, drivenIndex, ops) => {
  const backend = state.backend
  const oldOutputs = backend.outputs ?? []
  const oldByOutput = new Map(oldOutputs.map((record) => [record.id, record]))
  const freshByConnector = fresh_index(freshOutputs)
  const card = cardsByIndex.get(drivenIndex) ?? backend.drms?.get(drivenIndex) ?? null
  const removed = []
  let primaryRemoved = false
  for (const head of active_heads(backend)) {
    if (head.cardIndex !== drivenIndex) continue
    const connector = connector_of(card, head.connectorId)
    const fresh = freshByConnector.get(record_key(head)) ?? null
    const renamed = fresh !== null && fresh.name !== head.name
    if (connector_usable(connector) && renamed !== true) continue
    if (head.primary === true) primaryRemoved = true
    const snapshot = await remove_head(state, head, card, fresh, oldByOutput.get(head.outputId), ops)
    if (renamed) snapshot.connected = false
    removed.push(snapshot)
  }
  prune_inactive(state, card, drivenIndex)
  if (removed.length === 0) return removed
  if (primaryRemoved && active_heads(backend).length > 0) backend.lastFlip = null
  sync_primary_flags(state, null)
  relayout_screen(state)
  update_output_records(state)
  damage_remaining(state)
  return removed
}

const placement_of = (backend, mode) => {
  const placed = active_heads(backend).map((head) => ({
    x: head.x ?? 0,
    y: head.y ?? 0,
    width: head.width ?? 0,
    height: head.height ?? 0,
    active: true,
    primary: head.primary === true,
  }))
  return auto_place(placed, { width: mode_width(mode), height: mode_height(mode) })
}

const configured_output = (state, backend, head) =>
  backend.configOutput ?? state.config?.output ?? head?.name ?? null

const configured_mode = (state, backend) =>
  backend.configMode !== undefined ? backend.configMode : state.config?.mode ?? null

const wants = (state, backend, connector, mode, head) => {
  const wanted = configured_mode(state, backend)
  if (connector.name !== configured_output(state, backend, head)) return mode
  if (wanted === null || wanted === undefined) return mode
  return pick_mode(connector, wanted)
}

const head_present = (backend, outputId) =>
  (backend.heads ?? []).some((head) => head.outputId === outputId)

const enable_one = async (state, record, card, ops) => {
  const backend = state.backend
  const connector = connector_of(card, record.connectorId)
  if (!connector_usable(connector)) return null
  const primary = (state.backend?.heads ?? []).find((head) => head.primary === true) ?? null
  const mode = wants(state, backend, connector, pick_mode(connector), primary)
  if (!has_mode(mode)) return null
  const resources = card?.drm?.resources ?? { crtcs: [] }
  const used = new Set(active_heads(backend)
    .filter((head) => head.cardIndex === record.cardIndex)
    .map((head) => head.drmCrtcId))
  const crtcId = connector_crtc(connector, resources, used)
  if (!(crtcId > 0)) {
    log_once(backend, `enable:${record.id}`, `dominux: cannot enable ${record.name}: no free CRTC`)
    return null
  }
  const active = active_heads(backend)
  const isPrimary = active.length === 0
  const multiheadNext = active.length + 1 > 1
  const dedicated = multiheadNext !== true && backend.multihead !== true
  const position = placement_of(backend, mode)
  const head = await attach_head(state, { ...record, x: position.x, y: position.y }, card, mode, crtcId, {
    primary: isPrimary,
    dedicated,
    cpu: backend.cpuScanout === true,
    commit: true,
    ops,
  }).catch(the_error)
  if (head instanceof Error || head === null || head === undefined) {
    const message = head instanceof Error ? head.message : 'cannot attach the head'
    log_once(backend, `enable:${record.id}`, `dominux: cannot enable ${record.name}: ${message}`)
    return null
  }
  backend.heads.push(head)
  if (isPrimary) {
    state.randrPrimary = record.id
    head.primary = true
  }
  if (multiheadNext) await activate_multihead(state)
  sync_primary_flags(state, null)
  relayout_screen(state)
  update_output_records(state)
  carry_damage(state, [head_root_box(head, head_origin(backend))])
  clear_log(backend, `enable:${record.id}`)
  clear_log(backend, 'zero-heads')
  return head
}

export const auto_enable_usable = async (state, freshOutputs, cardsByIndex, drivenIndex, ops) => {
  const backend = state.backend
  if (!Array.isArray(backend?.heads)) return []
  const card = cardsByIndex.get(drivenIndex) ?? backend.drms?.get(drivenIndex) ?? null
  if (card === null || card === undefined) return []
  const ordered = freshOutputs
    .filter((record) => record.cardIndex === drivenIndex)
    .sort((left, right) => (left.connectorId ?? 0) - (right.connectorId ?? 0) ||
      String(left.name ?? '').localeCompare(String(right.name ?? '')))
  const enabled = []
  for (const record of ordered) {
    if (head_present(backend, record.id)) continue
    if (backend.autoDisabled instanceof Set && backend.autoDisabled.has(record.id)) continue
    if (record.connected !== true) continue
    const head = await enable_one(state, record, card, ops)
    if (head !== null) enabled.push(head)
  }
  return enabled
}

export const auto_damage_heads = (state) => damage_remaining(state)
