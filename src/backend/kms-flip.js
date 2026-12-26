// kms-flip — page-flip issue, mode-set fallback, flip timestamps and MSC
// fallback shared by single-head and multi-head presentation.

import { page_flip, atomic_flip, set_crtc } from './drm.js'
import { primary_head } from './head-model.js'
import { current_msc, period_of, refresh_of_mode } from './vblank.js'

const EINVAL = 22
const the_error = (error) => error

export const frame_period_of_mode = (mode) => 1000 / refresh_of_mode(mode)

export const frame_period_head = (head) => frame_period_of_mode(head?.mode)

export const frame_period = (backend) =>
  frame_period_of_mode(primary_head(backend)?.mode ?? backend?.kms?.mode)

export const commit_plane_head = async (head, fbId) => {
  const result = await Promise.resolve().then(() => set_crtc(head.cardFd, {
    crtcId: head.drmCrtcId,
    fbId,
    connectors: [head.connectorId],
    mode: head.mode,
  })).catch(the_error)
  return result instanceof Error ? result : null
}

export const default_flip_ops = {
  page_flip,
  atomic_flip,
  commit_plane: commit_plane_head,
}

export const flip_plane_head = async (head, fbId, ops = default_flip_ops) => {
  const result = await Promise.resolve().then(() => ops.page_flip(head.cardFd, head.drmCrtcId, fbId)).catch(the_error)
  if (result instanceof Error) return result
  if (result?.ok === true) return true
  if (result?.errno !== EINVAL) {
    return new Error(`dominux: PAGE_FLIP crtc=${head.drmCrtcId}: ${result?.message ?? 'failed'}`)
  }
  const atomic = await Promise.resolve().then(() => ops.atomic_flip(head.cardFd, {
    crtcId: head.drmCrtcId,
    planeId: head.planeId,
    fbId,
    width: head.width,
    height: head.height,
  })).catch(the_error)
  if (!(atomic instanceof Error) && atomic?.ok === true) return true
  const committed = await Promise.resolve().then(() => ops.commit_plane(head, fbId)).catch(the_error)
  if (committed instanceof Error) return committed
  return false
}

export const flip_ust = (backend, flip) => {
  const mono = flip.tvSec * 1000000 + flip.tvUsec
  if (!(mono > 0)) return Date.now() * 1000
  if (!(backend.monoOffset > 0)) backend.monoOffset = Date.now() * 1000 - mono
  return mono + backend.monoOffset
}

export const resolve_flip_msc = (target, flip, ust) => {
  const backend = target.backend
  const last = backend.lastFlip ?? null
  const frame = flip.frame ?? 0
  const next = (msc) => {
    backend.lastFlip = { msc, ust }
    return msc
  }
  if (frame > 0) return next(last !== null && frame <= last.msc ? last.msc + 1 : frame)
  if (last === null) return next(Math.max(1, current_msc(target, ust)))
  const steps = Math.max(1, Math.round((ust - last.ust) / Math.max(1, period_of(target))))
  return next(last.msc + steps)
}

export const settle_prime_flip_head = (head) => {
  if (head.primeFlipTo === null || head.primeFlipTo === undefined) return null
  head.primeFront = head.primeFlipTo
  if (Array.isArray(head.exportFbs) && head.exportFbs[head.primeFront] !== undefined) {
    head.kms.fbId = head.exportFbs[head.primeFront]
  }
  head.primeFlipTo = null
  return null
}
