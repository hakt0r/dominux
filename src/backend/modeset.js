// modeset — apply the RandR configure/rescan contract to the multi-head KMS
// backend. Every head keeps its own CRTC, plane and scanout buffers; one head
// can change independently of the others.

import { auto_place, connector_crtc, has_mode } from './layout.js'
import { pick_mode } from './drm.js'
import { RANDR_ROTATION } from 'rt:x11/server/protocol/randr.js'
import {
  active_heads,
  find_head,
  install_aliases,
  primary_head,
  sync_primary_flags,
  update_output_records,
} from './head-model.js'
import { relayout_screen } from './head-layout.js'
import {
  allocate_scanout,
  assign_scanout,
  attach_head,
  destroy_head_mode,
  make_kms,
  merge_ops,
  mode_height,
  mode_width,
  release_desc,
  release_scanout,
} from './head-scanout.js'
import { cancel_head_pending } from './head-flip.js'
import { activate_multihead, deactivate_multihead } from './head-mode.js'
import { randr_serial } from './randr-serial.js'

const FAILED = Object.freeze({ ok: false, status: 3 })
const SUCCESS = Object.freeze({ ok: true, status: 0 })
const the_error = (error) => error

const record_of = (state, change) => {
  const records = state.backend?.outputs ?? []
  if (change.outputId !== undefined && change.outputId > 0) {
    return records.find((record) => record.id === change.outputId) ?? null
  }
  const heads = active_heads(state.backend)
  if (change.crtcId !== undefined && change.crtcId > 0) {
    const head = heads.find((candidate) => candidate.drmCrtcId === change.crtcId) ??
      heads.find((candidate) => candidate.crtc === change.crtc) ?? null
    if (head !== null) return records.find((record) => record.id === head.outputId) ?? null
    const active = records.find((record) => record.drmCrtcId === change.crtcId && record.active === true)
    if (active !== undefined) return active
  }
  if (change.crtc !== undefined && change.crtc > 0) {
    return records.find((record) => record.crtc === change.crtc || record.drmCrtcId === change.crtc) ?? null
  }
  return null
}

const normalized_mode = (mode) => {
  const width = mode_width(mode)
  const height = mode_height(mode)
  if (!(width > 0) || !(height > 0)) return null
  if (mode.hdisplay > 0 && mode.vdisplay > 0) return mode
  return { ...mode, hdisplay: width, vdisplay: height, width, height }
}

const raw_mode = (target, wanted) => {
  if (wanted === null || wanted === undefined) return normalized_mode(pick_mode({ modes: target?.modes ?? [] }))
  const modes = target?.modes ?? []
  const width = mode_width(wanted)
  const height = mode_height(wanted)
  const found = modes.find((mode) => wanted.name !== undefined && mode.name === wanted.name) ??
    modes.find((mode) => mode_width(mode) === width && mode_height(mode) === height) ?? null
  return found !== null ? normalized_mode(found) : normalized_mode(wanted)
}

const same_vrefresh = (left, right) =>
  left === null || left === undefined || right === null || right === undefined || left === right

const same_mode = (left, right) =>
  left !== null && left !== undefined && right !== null && right !== undefined &&
  mode_width(left) === mode_width(right) && mode_height(left) === mode_height(right) &&
  String(left.name ?? '') === String(right.name ?? '') &&
  same_vrefresh(left.vrefresh, right.vrefresh)

const valid_rotation = (change) => {
  const rotation = change.rotation ?? 0
  if (rotation !== 0 && rotation !== RANDR_ROTATION.Rotate0) return false
  return (change.reflect ?? 0) === 0
}

const clone_request = (change) => Array.isArray(change.outputIds) && change.outputIds.length > 1

const card_of = (state, target) => state.backend?.drms?.get(target.cardIndex) ?? null

const crtc_for = (card, target, change, used) => {
  const resources = card?.drm?.resources ?? { crtcs: [] }
  const crtcs = resources.crtcs ?? []
  if (change.crtcId > 0) return crtcs.includes(change.crtcId) ? change.crtcId : 0
  if (target.drmCrtcId > 0) return crtcs.includes(target.drmCrtcId) ? target.drmCrtcId : 0
  const connector = card.drm.connectors?.find((entry) => entry.id === target.connectorId) ?? {
    crtcId: 0,
    connected: true,
    encoder: { possibleCrtcs: 0 },
  }
  return connector_crtc(connector, resources, used)
}


const auto_position = (backend, width, height) => {
  const placed = active_heads(backend).map((head) => ({
    x: head.x ?? 0, y: head.y ?? 0, width: head.width ?? 0, height: head.height ?? 0, active: true,
  }))
  return auto_place(placed, { width, height })
}

const apply_primary = (state, target, change, existing) => {
  if (change.primary === true) state.randrPrimary = target.id
  const preferred = state.randrPrimary !== undefined && state.randrPrimary !== null && state.randrPrimary !== 0
    ? state.randrPrimary
    : existing?.primary === true ? target.id : null
  return sync_primary_flags(state, preferred)
}

const position_of = (state, target, change, existing, mode) => {
  if (change.x !== undefined && change.x !== null && change.y !== undefined && change.y !== null) {
    return { x: change.x, y: change.y }
  }
  if (existing !== null && existing !== undefined) {
    return { x: change.x ?? existing.x ?? 0, y: change.y ?? existing.y ?? 0 }
  }
  if (change.x !== undefined && change.x !== null) return { x: change.x, y: change.y ?? 0 }
  return auto_position(state.backend, mode_width(mode), mode_height(mode))
}

const previous_desc = (head) => ({
  cardFd: head.cardFd,
  cpuScanout: head.cpuScanout,
  buffers: head.buffers,
  exportImages: head.exportImages,
  exportFbs: head.exportFbs,
  cpuImage: head.cpuImage,
  scanoutImage: head.scanoutImage,
  ownsScanoutImage: head.ownsScanoutImage,
  kms: null,
})

const release_previous = async (backend, previous, ops) => {
  if (previous === null) return null
  await release_scanout(backend, previous, ops).catch(the_error)
  return null
}

const update_position = async (state, target, head, change, mode, ops) => {
  const position = position_of(state, target, change, head, head.mode)
  head.x = position.x
  head.y = position.y
  apply_primary(state, target, change, head)
  relayout_screen(state)
  update_output_records(state)
  state.backend.needFullCompose = state.backend.multihead === true ? true : state.backend.needFullCompose
  return SUCCESS
}

const change_mode = async (state, target, head, change, mode, ops) => {
  const backend = state.backend
  const dedicated = backend.multihead !== true
  const desc = await allocate_scanout(backend, head.cardFd, mode, {
    cpu: head.cpuScanout === true || backend.cpuScanout === true,
    dedicated,
    ops,
  }).catch(the_error)
  if (desc === null || desc === undefined || desc instanceof Error) return FAILED
  const modeId = await Promise.resolve().then(() => ops.create_mode_blob(head.cardFd, mode)).catch(the_error)
  if (modeId instanceof Error || modeId === null || modeId === undefined) {
    await release_desc(backend, head.cardFd, desc, ops).catch(the_error)
    return FAILED
  }
  const committed = await Promise.resolve().then(() => ops.set_crtc(head.cardFd, {
    crtcId: head.drmCrtcId,
    fbId: desc.fbId,
    connectors: [head.connectorId],
    mode,
  })).catch(the_error)
  if (committed instanceof Error) {
    await release_desc(backend, head.cardFd, desc, ops).catch(the_error)
    await destroy_head_mode(backend, head.cardFd, modeId, ops)
    return FAILED
  }
  const previous = previous_desc(head)
  const previousModeId = head.modeId
  await cancel_head_pending(state, head).catch(the_error)
  const position = position_of(state, target, change, head, mode)
  head.mode = mode
  head.modeId = modeId
  head.width = mode_width(mode)
  head.height = mode_height(mode)
  head.x = position.x
  head.y = position.y
  head.kms = make_kms({
    cardIndex: head.cardIndex,
    crtcId: head.drmCrtcId,
    planeId: head.planeId,
    cursorPlaneId: head.cursorPlaneId,
    modeId,
    connectorId: head.connectorId,
    mode,
    fbId: desc.fbId,
  })
  assign_scanout(head, desc)
  head.modeSet = true
  head.kms.fbId = desc.fbId
  head.scanoutFb = desc.fbId
  await release_previous(backend, previous, ops)
  await destroy_head_mode(backend, head.cardFd, previousModeId, ops)
  apply_primary(state, target, change, head)
  relayout_screen(state)
  update_output_records(state)
  if (backend.multihead === true) backend.needFullCompose = true
  return SUCCESS
}

const update_existing = async (state, target, head, change, mode, ops) => {
  if (change.crtcId > 0 && change.crtcId !== head.drmCrtcId) return FAILED
  if (same_mode(head.mode, mode)) return update_position(state, target, head, change, mode, ops)
  return change_mode(state, target, head, change, mode, ops)
}

const enable_head = async (state, target, card, mode, change, ops) => {
  const backend = state.backend
  const existing = find_head(backend, { outputId: target.id })
  if (existing !== null && existing.active !== false) {
    return update_existing(state, target, existing, change, mode, ops)
  }
  const primary = primary_head(backend)
  const driven = primary?.cardIndex ?? backend.primaryCardIndex ?? 0
  if (target.cardIndex !== driven) {
    console.error(`dominux: output ${target.name} on card${target.cardIndex} is not on the driven card`)
    return FAILED
  }
  if (target.connected === false) return FAILED
  const used = new Set(active_heads(backend).map((head) => head.drmCrtcId))
  const crtcId = crtc_for(card, target, change, used)
  if (!(crtcId > 0)) return FAILED
  if (active_heads(backend).some((head) => head.drmCrtcId === crtcId && head.cardIndex === target.cardIndex)) return FAILED
  const active = active_heads(backend)
  const multiheadNext = backend.multihead === true || active.length + 1 > 1
  const position = position_of(state, target, change, null, mode)
  const isPrimary = change.primary === true || state.randrPrimary === target.id || active.length === 0
  const output = { ...target, x: position.x, y: position.y }
  const head = await attach_head(state, output, card, mode, crtcId, {
    primary: isPrimary,
    dedicated: !multiheadNext,
    cpu: backend.cpuScanout === true,
    commit: true,
    ops,
  }).catch(the_error)
  if (head instanceof Error || head === null || head === undefined) {
    if (head instanceof Error) console.error(`dominux: cannot enable ${target.name}: ${head.message}`)
    return FAILED
  }
  if (existing !== null) {
    const index = backend.heads.indexOf(existing)
    if (index >= 0) backend.heads[index] = head
    else backend.heads.push(head)
  } else {
    backend.heads.push(head)
  }
  if (multiheadNext) await activate_multihead(state)
  if (isPrimary) state.randrPrimary = target.id
  apply_primary(state, target, change, head)
  relayout_screen(state)
  update_output_records(state)
  if (backend.multihead === true) backend.needFullCompose = true
  return SUCCESS
}

const turn_off = async (state, target, change, ops) => {
  const backend = state.backend
  const head = (target !== null ? find_head(backend, { outputId: target.id }) : null) ??
    (change.crtcId > 0 ? active_heads(backend).find((entry) => entry.drmCrtcId === change.crtcId) ?? null : null)
  if (head === null || head.active === false) {
    if (target !== null) {
      target.active = false
      target.mode = null
      target.width = 0
      target.height = 0
      target.primary = false
      if (backend.autoDisabled instanceof Set) backend.autoDisabled.add(target.id)
    }
    sync_primary_flags(state, null)
    relayout_screen(state)
    update_output_records(state)
    return SUCCESS
  }
  const disabled = await Promise.resolve().then(() => ops.disable_crtc(head.cardFd, {
    crtcId: head.drmCrtcId,
    connectors: [head.connectorId],
  })).catch(the_error)
  if (disabled instanceof Error) return FAILED
  await cancel_head_pending(state, head).catch(the_error)
  const modeId = head.modeId
  head.active = false
  head.outputOff = true
  head.modeSet = false
  head.flipPending = false
  head.flipIndex = null
  head.primeFlipTo = null
  head.primeAwait = null
  head.primeStaged = null
  head.firstFrame = true
  head.residualDamage = []
  head.frameKey = null
  head.primary = false
  await release_scanout(backend, head, ops).catch(the_error)
  await destroy_head_mode(backend, head.cardFd, modeId, ops)
  head.modeId = 0
  sync_primary_flags(state, null)
  relayout_screen(state)
  update_output_records(state)
  backend.needFullCompose = backend.multihead === true ? true : backend.needFullCompose
  await deactivate_multihead(state)
  if (backend.autoDisabled instanceof Set) backend.autoDisabled.add(target.id)
  return SUCCESS
}

const configure_locked = async (state, change, overrides = {}) => {
  const backend = state.backend
  if (backend === null || backend === undefined || !Array.isArray(backend.outputs)) return FAILED
  if (change === null || change === undefined) return FAILED
  install_aliases(backend)
  const ops = merge_ops(overrides)
  if (!valid_rotation(change) || clone_request(change)) return FAILED
  const target = record_of(state, change)
  if (target === null) return FAILED
  const mode_missing = change.mode === null || change.mode === undefined
  const off = change.off === true || (mode_missing && (change.modeId ?? 0) === 0 && change.off !== false)
  if (off) return turn_off(state, target, change, ops)
  const mode = raw_mode(target, change.mode)
  if (!has_mode(mode)) return FAILED
  if (target.connected === false) return FAILED
  const card = card_of(state, target)
  if (card === null) return FAILED
  if (backend.autoDisabled instanceof Set) backend.autoDisabled.delete(target.id)
  return enable_head(state, target, card, mode, change, ops)
}

export const randr_configure = (state, change, overrides = {}) =>
  randr_serial(state, () => configure_locked(state, change, overrides))

export { randr_rescan, randr_primary, randr_resize } from './modeset-rescan.js'
