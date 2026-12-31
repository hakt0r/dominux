import { PRESENT_COMPLETE_KIND, PRESENT_COMPLETE_MODE, PRESENT_OPTION } from 'rt:x11/server/protocol/present.js'
import { align_msc, current_msc, period_of, vblank_ust } from '../../backend/vblank.js'
import { copy_pixmap, report } from './copy.js'
import { deliver_when_ready, enqueue } from './core.js'
import { notify_complete } from './events.js'
import { received } from './latency.js'
import { now_us, present_lead, present_marks } from './state.js'
// The compose → flip pipeline runs inside the vblank interval before the target,
// so delivery starts one period before it (present_lead). A target closer than
// the pipeline can finish is moved to the next vblank so the flip does not miss
// it and slip.
const COMPOSE_GUARD_US = 4_000
const resolve_target = (state, record, previous = null, guarded = true) => {
  const at = now_us(), now = current_msc(state, at), mark = previous?.msc ?? 0
  const requested = record.targetMsc > 0 ? record.targetMsc : now + 1
  let msc = Math.max(requested, now + 1, mark + 1)
  if (guarded === true) {
    const earliest = at + COMPOSE_GUARD_US
    while (vblank_ust(state, msc) < earliest) msc += 1
  }
  msc = align_msc(msc, record.divisor ?? 0, record.remainder ?? 0)
  return { msc, ust: vblank_ust(state, msc) }
}
const schedule = (state, record) => {
  const marks = present_marks(state), previous = marks.get(record.window) ?? null
  const target = resolve_target(state, record, previous)
  marks.set(record.window, { msc: target.msc, at: Date.now(), record: state.resources.get(record.window) })
  return target
}
export const notify_msc = (state, window, record) => {
  if (!(record.targetMsc > 0)) {
    const ust = now_us()
    notify_complete(
      state,
      window,
      record.serial,
      ust,
      current_msc(state, ust),
      PRESENT_COMPLETE_KIND.NotifyMSC,
      PRESENT_COMPLETE_MODE.Copy,
    )
    return null
  }
  const target = resolve_target(state, record, null, false)
  return enqueue(state, target.ust + present_lead(period_of(state)), () => {
    notify_complete(
      state,
      window,
      record.serial,
      target.ust,
      target.msc,
      PRESENT_COMPLETE_KIND.NotifyMSC,
      PRESENT_COMPLETE_MODE.Copy,
    )
    return null
  })
}
export const present = (state, record) => {
  received(record, state)
  if ((record.options & PRESENT_OPTION.Async) !== 0) {
    Promise.resolve().then(() => deliver_when_ready(state, record, null)).catch(report)
    return null
  }
  const target = schedule(state, record)
  return enqueue(state, target.ust, () => deliver_when_ready(state, record, target))
}
export const queue_present = (state, record) => {
  received(record, state)
  return record.pixmap > 0 ? enqueue(state, now_us(), () => copy_pixmap(state, record)) : null
}
