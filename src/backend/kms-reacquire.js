import { set_crtc } from './drm.js'
import { resync_hardware_cursor } from './cursor.js'
import { carry_damage } from '../server/damage-frame.js'
import { active_heads, primary_head } from './head-model.js'
import { head_set_crtc } from './head-scanout.js'
import { settle_prime_flip_head } from './kms-flip.js'
import { cancel_head_token } from './head-flip.js'
import { the_error } from '../async.js'
const settle_backend_flip = (backend) => {
  const head = primary_head(backend)
  if (head !== null) return settle_prime_flip_head(head)
  if (backend.primeFlipTo == null) return null
  backend.primeFront = backend.primeFlipTo
  backend.kms.fbId = backend.exportFbs[backend.primeFront]
  backend.primeFlipTo = null
  return null
}
const commit_plane = (target, fbId) => {
  const kms = target.backend.kms
  return set_crtc(target.backend.drmFd, { crtcId: kms.crtcId, fbId, connectors: [kms.connectorId], mode: kms.mode })
}
const reacquire_single = async (state) => {
  const backend = state.backend
  settle_backend_flip(backend)
  backend.flipPending = false
  backend.flipIndex = null
  backend.directPending = false
  backend.primeAwait = null
  backend.primeStaged = null
  backend.nextFrameAt = 0
  if (backend.outputOff === true) return null
  const fbId = backend.scanoutFb > 0 ? backend.scanoutFb : backend.kms?.fbId ?? 0
  if (!(fbId > 0)) return null
  const committed = await commit_plane(state, fbId).catch(the_error)
  if (committed instanceof Error) {
    if (backend.vtErrorLogged !== true) {
      backend.vtErrorLogged = true
      console.error(`dominux: VT reacquire could not set the CRTC: ${committed.message}`)
    }
    return null
  }
  await resync_hardware_cursor(state)
  return carry_damage(state, [{ x: 0, y: 0, width: state.screen.width, height: state.screen.height }])
}
export const reacquired = async (state) => {
  const backend = state.backend
  const heads = active_heads(backend)
  if (heads.length === 0) return reacquire_single(state)
  let restored = false
  for (const head of heads) {
    if (head.pendingFlip != null) head.pendingFlip = null
    if (head.frameKey != null) cancel_head_token(state, head)
    if (head.cpuScanout === true && head.flipIndex != null) {
      head.frontIndex = head.flipIndex
      head.flipIndex = null
    } else if (head.exportImages != null) settle_prime_flip_head(head)
    head.flipPending = false
    head.primeAwait = null
    head.primeStaged = null
    head.nextFrameAt = 0
    if (head.outputOff === true || head.active === false) continue
    const fbId = head.scanoutFb > 0 ? head.scanoutFb : head.kms?.fbId ?? 0
    if (!(fbId > 0)) continue
    const committed = await head_set_crtc(head, fbId).catch(the_error)
    if (committed instanceof Error) {
      if (backend.vtErrorLogged !== true) {
        backend.vtErrorLogged = true
        console.error(`dominux: VT reacquire could not set the CRTC: ${committed.message}`)
      }
      continue
    }
    restored = true
  }
  backend.flipPending = false
  backend.flipIndex = null
  backend.directPending = false
  backend.primeAwait = null
  backend.primeStaged = null
  backend.nextFrameAt = 0
  if (!restored) return null
  await resync_hardware_cursor(state)
  if (backend.multihead === true) backend.needFullCompose = true
  return carry_damage(state, [{ x: 0, y: 0, width: state.screen.width, height: state.screen.height }])
}
