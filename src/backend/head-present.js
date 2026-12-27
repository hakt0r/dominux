// head-present — multi-head presentation: compose damage once into the virtual
// root, blit each head's crop into a free export buffer, flip per head and
// complete presents only after every head that carried the frame flipped.

import { carry_damage, coalesce_rects, take_screen_damage } from '../server/damage-frame.js'
import { image as paint_image, renderer_of } from '../server/render_ops.js'
import { current_msc } from './vblank.js'
import {
  active_heads,
  head_local_rects,
  local_to_root,
  full_head_rect,
  head_origin,
} from './head-model.js'
import { prime_ready, wait_renderer } from './render-wait.js'
import { commit_plane_head, default_flip_ops, flip_plane_head, frame_period_head } from './kms-flip.js'
import {
  cancel_head_token,
  clear_stale_head,
  finish_token,
  missed_for,
  record_missed,
  restore_missed,
  save_residual,
  stale_head_flip,
} from './head-flip.js'
import { write_dumb_full } from './drm.js'
import { trace } from '../server/trace.js'

const FLIP_WAIT_FRAMES = 4
const the_error = (error) => error
const vt_allows = (vt) => typeof vt?.active !== 'function' || vt.active() === true

export { complete_head_flip, cancel_head_pending, cancel_head_token } from './head-flip.js'

export const free_head_export = (head) => {
  const images = head.exportImages
  if (!Array.isArray(images)) return null
  for (let index = 0; index < images.length; index++) {
    if (index === head.primeFront || index === head.primeFlipTo || index === head.primeStaged) continue
    if (head.pendingFlip?.index === index) continue
    return index
  }
  return null
}

const head_busy = (head) =>
  head.flipPending === true || head.pendingFlip !== null && head.pendingFlip !== undefined ||
  head.primeAwait !== null && head.primeAwait !== undefined ||
  head.primeStaged !== null && head.primeStaged !== undefined

const first_needs_frame = (head) => head.firstFrame === true && head_busy(head) !== true

const head_damage = (head, root_rects, full, origin) => {
  const bounds = full_head_rect(head)
  const local = head_local_rects(head, root_rects, origin)
  const combined = [...local, ...(head.residualDamage ?? [])]
  if (full || first_needs_frame(head)) combined.push(bounds)
  head.residualDamage = []
  return coalesce_rects(combined, bounds)
}

const queue_prime_blit = (state, head, index, virtual, origin, blit_rects) => {
  for (const rect of blit_rects) {
    const source = local_to_root(head, rect, origin)
    paint_image(state, head.exportImages[index], virtual, source, rect, 'src', { clip: rect })
  }
  return null
}

const queue_cpu_blit = (state, head, virtual, origin) => {
  const box = full_head_rect(head)
  if (head.cpuImage === null || head.cpuImage === undefined) return null
  const source = local_to_root(head, { x: 0, y: 0, width: box.width, height: box.height }, origin)
  paint_image(state, head.cpuImage, virtual, source, box, 'src', { clip: box })
  return null
}

const prepare_target = (state, head, local, virtual, origin) => {
  if (head.cpuScanout === true) {
    if (head.cpuImage === null || head.cpuImage === undefined) return null
    const box = full_head_rect(head)
    queue_cpu_blit(state, head, virtual, origin)
    return { head, index: 1 - (head.frontIndex ?? 0), local: [box], blit: [box] }
  }
  const index = free_head_export(head)
  if (index === null) return null
  const missed = missed_for(head, index)
  const blit = coalesce_rects([...missed, ...local], full_head_rect(head))
  queue_prime_blit(state, head, index, virtual, origin, blit)
  return { head, index, local, blit }
}

const abort_targets = (state, targets, token, error) => {
  const backend = state.backend
  for (const target of targets) {
    const { head } = target
    head.pendingFlip = null
    restore_missed(head, target.blit)
    save_residual(head, target.local)
    head.frameKey = null
  }
  if (token !== null && token !== undefined && token.finished !== true) {
    token.pending.clear()
    token.finished = true
    const now = Date.now() * 1000
    state.flipDone?.(state, token, current_msc(state, now), now)
  }
  if (backend.headRenderPending === true && !active_heads(backend).some((head) => head.pendingFlip !== null &&
      head.pendingFlip !== undefined)) backend.headRenderPending = false
  return error
}

export const compose_and_present_heads = async (state, rects, compose_damage) => {
  const backend = state.backend
  const renderer = renderer_of(state)
  const virtual = backend.rootImage ?? null
  if (renderer === null || virtual === null) return new Error('dominux: composition is unavailable')
  const screen = { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
  const taken = coalesce_rects(rects, screen)
  const full = backend.needFullCompose === true
  const root_rects = full ? coalesce_rects([...taken, screen], screen) : taken
  if (root_rects.length > 0 && compose_damage(state, root_rects, virtual) !== true) {
    carry_damage(state, root_rects.length > 0 ? root_rects : [screen])
    return new Error('dominux: composition is unavailable')
  }
  if (full) backend.needFullCompose = false
  const origin = head_origin(backend)
  const heads = active_heads(backend)
  const targets = []
  for (const head of heads) {
    const local = head_damage(head, root_rects, full, origin)
    if (local.length === 0) continue
    if (head_busy(head)) {
      save_residual(head, local)
      continue
    }
    const target = prepare_target(state, head, local, virtual, origin)
    if (target === null) {
      save_residual(head, local)
      continue
    }
    targets.push(target)
  }
  if (targets.length === 0) return null
  const token = { pending: new Set(targets.map((target) => target.head)), finished: false }
  const startedAt = Date.now()
  for (const target of targets) {
    const { head, index } = target
    head.frameKey = token
    head.pendingFlip = { index, local: target.local, blit: target.blit }
    head.primeBack = index
    head.renderStartedAt = startedAt
    if (head.cpuScanout !== true) record_missed(head, index, target.local)
  }
  state.frameComposed?.(state, token)
  trace('compose', () => ({ heads: targets.map((target) => target.head.name), rects: root_rects.length }))
  const queued = Array.isArray(renderer.ops) ? renderer.ops.length : 0
  const flushed = await Promise.resolve(renderer.flush({ wait: false })).catch(the_error)
  if (flushed instanceof Error) {
    if (full) backend.needFullCompose = true
    carry_damage(state, root_rects.length > 0 ? root_rects : [screen])
    return abort_targets(state, targets, token, flushed)
  }
  backend.headRenderPending = queued > 0
  if (queued > 0) {
    backend.headRenderAt = startedAt
    backend.headRenderStallLogged = false
  }
  return null
}

const copy_cpu_head = async (head, pending, renderer) => {
  const pixels = await Promise.resolve(renderer.readback(head.cpuImage, full_head_rect(head))).catch(the_error)
  if (pixels instanceof Error || pixels === null || pixels === undefined) {
    return pixels instanceof Error ? pixels : new Error('dominux: cpu head readback failed')
  }
  const pitch = head.buffers[pending.index].dumb.pitch
  const row = head.width * 4
  for (let y = 0; y < head.height; y++) {
    head.scanoutShadow.set(pixels.subarray(y * row, (y + 1) * row), y * pitch)
  }
  const written = await Promise.resolve(write_dumb_full(head.buffers[pending.index].dumb, head.scanoutShadow))
    .catch(the_error)
  return written instanceof Error ? written : null
}

const render_age_ms = (head, backend, now) =>
  now - (head.renderStartedAt ?? backend.headRenderAt ?? now)

const stalled_heads = (heads, backend, now) =>
  heads.filter((head) => render_age_ms(head, backend, now) >= Math.max(16, frame_period_head(head)) * FLIP_WAIT_FRAMES)

const report_stall = (backend, heads, now) => {
  if (backend.headRenderStallLogged === true) return null
  backend.headRenderStallLogged = true
  const ages = heads.map((head) => `${head.name} ${Math.round(render_age_ms(head, backend, now))}ms`)
  console.error(`dominux: head render stalled on ${ages.join(', ')}`)
  return null
}

const settle_first_frame = (head, index, fb) => {
  if (head.cpuScanout === true) head.frontIndex = index
  else {
    head.primeFront = index
    head.primeBack = index
  }
  head.kms.fbId = fb
  head.scanoutFb = fb
  head.modeSet = true
  head.firstFrame = false
  head.nextFrameAt = Date.now() + frame_period_head(head)
  head.flipIssuedAt = Date.now()
  return null
}

export const flush_head_renders = async (state, ops = null) => {
  const backend = state.backend
  if (backend === null || backend === undefined || backend.multihead !== true) return null
  if (!vt_allows(backend.vt)) return null
  const pending_heads = active_heads(backend)
    .filter((head) => head.pendingFlip !== null && head.pendingFlip !== undefined)
  if (pending_heads.length === 0) {
    backend.headRenderPending = false
    backend.headRenderStallLogged = false
    return null
  }
  const renderer = backend.renderer
  if (renderer === null || renderer === undefined) {
    backend.headRenderPending = false
    return null
  }
  const ready = await prime_ready(renderer).catch(the_error)
  if (ready instanceof Error) return ready
  if (ready !== true) {
    const now = Date.now()
    const stalled = stalled_heads(pending_heads, backend, now)
    if (stalled.length === 0) return null
    report_stall(backend, stalled, now)
    const waited = await wait_renderer(renderer).catch(the_error)
    if (waited instanceof Error) return waited
    if (waited === false) return null
    const settled = await prime_ready(renderer).catch(the_error)
    if (settled instanceof Error) return settled
    if (settled !== true) return null
  }
  backend.headRenderPending = false
  backend.headRenderStallLogged = false
  const flip_ops = ops ?? backend.flipOps ?? default_flip_ops
  const commit_first = flip_ops.commit_plane ?? commit_plane_head
  for (const head of pending_heads) {
    const pending = head.pendingFlip
    head.pendingFlip = null
    head.renderStartedAt = null
    if (head.active === false) {
      cancel_head_token(state, head)
      continue
    }
    const index = pending.index
    const fb = head.cpuScanout === true ? head.buffers[index].fbId : head.exportFbs[index]
    if (head.cpuScanout === true) {
      const copied = await copy_cpu_head(head, pending, renderer).catch(the_error)
      if (copied instanceof Error) {
        restore_missed(head, pending.blit)
        save_residual(head, pending.local)
        cancel_head_token(state, head)
        continue
      }
    }
    if (head.modeSet !== true) {
      const committed = await Promise.resolve().then(() => commit_first(head, fb)).catch(the_error)
      if (committed instanceof Error) {
        console.error(`dominux: first frame commit failed on ${head.name}: ${committed.message}`)
        restore_missed(head, pending.blit)
        save_residual(head, pending.local)
        cancel_head_token(state, head)
        continue
      }
      settle_first_frame(head, index, fb)
      const now = Date.now() * 1000
      finish_token(state, head, current_msc(state, now), now)
      continue
    }
    const result = await flip_plane_head(head, fb, flip_ops)
    if (result instanceof Error) {
      console.error(`dominux: flip failed on ${head.name}: ${result.message}`)
      restore_missed(head, pending.blit)
      save_residual(head, pending.local)
      cancel_head_token(state, head)
      continue
    }
    head.scanoutFb = fb
    head.nextFrameAt = Date.now() + frame_period_head(head)
    head.flipIssuedAt = Date.now()
    if (result === true) {
      head.flipPending = true
      if (head.cpuScanout === true) head.flipIndex = index
      else {
        head.primeFlipTo = index
        head.primeBack = index
      }
      trace('flip', () => ({ head: head.name, index }))
      continue
    }
    if (head.cpuScanout === true) {
      head.frontIndex = index
      head.kms.fbId = fb
    } else {
      head.primeFront = index
      head.kms.fbId = fb
    }
    head.modeSet = true
    head.firstFrame = false
    const now = Date.now() * 1000
    finish_token(state, head, current_msc(state, now), now)
  }
  return null
}

export const present_kms_heads = async (state, compose_and_present) => {
  const backend = state.backend
  if (!vt_allows(backend?.vt)) return null
  const heads = active_heads(backend)
  if (heads.length === 0) {
    take_screen_damage(state)
    backend.sceneDirty = false
    return null
  }
  const renderer = backend.renderer
  if (renderer === null || renderer === undefined) {
    backend.sceneDirty = false
    return null
  }
  const now = Date.now()
  for (const head of heads) if (stale_head_flip(head, now)) clear_stale_head(state, head, now)
  const has_render = (head) => head.pendingFlip !== null && head.pendingFlip !== undefined
  if (heads.some(has_render)) {
    const flushed = await flush_head_renders(state)
    if (flushed instanceof Error) return flushed
    if (active_heads(backend).some(has_render)) return null
  }
  const damage = take_screen_damage(state)
  backend.sceneDirty = false
  const full = backend.needFullCompose === true
  const head_pending = heads.some((head) => first_needs_frame(head) || (head.residualDamage?.length ?? 0) > 0)
  if (!full && damage.length === 0 && !head_pending) return null
  return compose_and_present(state, damage)
}
