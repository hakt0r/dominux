import { coalesce_rects } from '../server/damage-frame.js'
import { current_msc, record_vblank } from './vblank.js'
import { active_heads, anchor_head, full_head_rect, primary_head } from './head-model.js'
import { wait_renderer } from './render-wait.js'
import { flip_ust, frame_period_head, resolve_flip_msc, settle_prime_flip_head } from './kms-flip.js'
import { reap_pixmap_fbs } from './direct.js'
import { trace } from '../server/trace.js'
import { the_error } from '../async.js'
const FLIP_WAIT_FRAMES = 4
export const missed_for = (head, index) => head.primeMissed?.[index] ?? []
export const record_missed = (head, index, rects) => {
  const lists = head.primeMissed
  if (!Array.isArray(lists)) return
  const bounds = full_head_rect(head)
  for (let other = 0; other < lists.length; other++) {
    if (other === index) lists[other] = []
    else lists[other] = coalesce_rects([...(lists[other] ?? []), ...rects], bounds)
  }
}
export const restore_missed = (head, rects) => {
  const lists = head.primeMissed
  if (!Array.isArray(lists) || rects.length === 0) return
  const bounds = full_head_rect(head)
  for (let index = 0; index < lists.length; index++) {
    lists[index] = coalesce_rects([...(lists[index] ?? []), ...rects], bounds)
  }
}
export const save_residual = (head, rects) => {
  if (rects.length === 0) return
  head.residualDamage = coalesce_rects([...(head.residualDamage ?? []), ...rects], full_head_rect(head))
}
export const finish_token = (state, head, msc, ust) => {
  const token = head.frameKey
  head.frameKey = null
  if (token == null || token.finished === true) return null
  token.pending.delete(head)
  if (token.pending.size > 0) return null
  token.finished = true
  state.flipDone?.(state, token, msc, ust)
  return null
}
export const cancel_head_token = (state, head) => {
  const now = Date.now() * 1000
  return finish_token(state, head, current_msc(state, now), now)
}
export const complete_head_flip = (state, head, flip) => {
  const backend = state.backend
  const anchor = anchor_head(backend), primary = primary_head(backend), ust = flip_ust(backend, flip)
  const anchored = anchor === null || head === anchor
  const msc = anchored ? resolve_flip_msc(state, flip, ust) : current_msc(state, ust)
  const direct = head === primary ? backend.direct ?? null : null, direct_record = direct?.record ?? null
  if (direct_record !== null) direct.record = null
  if (anchored) {
    state.frame = msc
    record_vblank(state, msc, ust)
  }
  head.lastFlip = { msc, ust }
  state.syncTick?.(state, msc)
  const index = head.exportImages == null ? null : head.primeFlipTo ?? null
  if (head.cpuScanout === true) {
    if (head.flipIndex != null) {
      head.frontIndex = head.flipIndex
      head.flipIndex = null
      if (Array.isArray(head.buffers) && head.buffers[head.frontIndex] !== undefined) {
        head.kms.fbId = head.buffers[head.frontIndex].fbId
      }
    }
  } else if (head.exportImages != null) settle_prime_flip_head(head)
  head.flipPending = false
  head.nextFrameAt = Date.now()
  head.flipCount = (head.flipCount ?? 0) + 1
  const at = Date.now(), issuedAt = head.flipIssuedAt > 0 ? head.flipIssuedAt : backend.flipIssuedAt ?? 0
  head.flipIssuedAt = 0
  state.metrics?.flip?.(head.name, {
    at,
    periodMs: frame_period_head(head),
    primary: head.primary === true,
    width: head.width,
    height: head.height,
    waitMs: issuedAt > 0 ? at - issuedAt : undefined,
  })
  head.firstFrame = false
  head.modeSet = true
  if (head === primary) {
    backend.directPending = false
    reap_pixmap_fbs(backend)
  }
  trace('flipdone', () => ({
    head: head.name,
    index,
    msc,
    latencyMs: issuedAt > 0 ? at - issuedAt : 0,
  }))
  if (backend.multihead === true) { if (head.frameKey != null) finish_token(state, head, msc, ust) }
  else state.flipDone?.(state, index, msc, ust)
  if (direct_record != null) state.directFlipDone?.(state, direct_record, msc, ust)
  return msc
}
export const stale_head_flip = (head, now) => {
  if (head.flipPending !== true) return false
  return (head.flipIssuedAt ?? 0) > 0 && now - head.flipIssuedAt > frame_period_head(head) * FLIP_WAIT_FRAMES
}
export const clear_stale_head = (state, head, now) => {
  if (head.cpuScanout === true && head.flipIndex != null) {
    head.frontIndex = head.flipIndex
    head.flipIndex = null
  } else if (head.exportImages != null) settle_prime_flip_head(head)
  head.flipPending = false
  head.flipIssuedAt = 0
  head.nextFrameAt = now
  if (head.frameKey != null) {
    const ust = now * 1000
    finish_token(state, head, current_msc(state, ust), ust)
  }
  return null
}
export const cancel_head_pending = async (state, head) => {
  const backend = state.backend
  let had_render = false
  if (head.pendingFlip != null) {
    had_render = true
    const pending = head.pendingFlip
    head.pendingFlip = null
    restore_missed(head, pending.blit)
    if (head.frameKey != null) cancel_head_token(state, head)
  } else if (head.frameKey != null) cancel_head_token(state, head)
  if (head.cpuScanout === true) head.flipIndex = null
  head.primeFlipTo = null
  head.primeStaged = null
  head.primeAwait = null
  head.flipPending = false
  if (had_render && backend.headRenderPending === true) {
    await wait_renderer(backend.renderer).catch(the_error)
    if (
      !active_heads(backend).some((entry) =>
        entry !== head && entry.pendingFlip !== null &&
        entry.pendingFlip !== undefined
      )
    ) backend.headRenderPending = false
  }
  return null
}
