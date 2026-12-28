import { PRESENT_COMPLETE_KIND, PRESENT_COMPLETE_MODE, PRESENT_OPTION } from 'rt:x11/server/protocol/present.js'
import { align_msc, current_msc, period_of, vblank_ust } from '../../backend/vblank.js'
import { copy_pixmap, report } from './copy.js'
import { deliver_when_ready, enqueue } from './core.js'
import { notify_complete } from './events.js'
import { now_us, present_lead, present_marks } from './state.js'
const resolve_target = (state, record, mark) => {
  const now = current_msc(state, now_us())
  const wanted = record.targetMsc > 0 ? record.targetMsc : now + 1
  const msc = align_msc(Math.max(wanted, now + 1, mark + 1), record.divisor ?? 0, record.remainder ?? 0)
  return { msc, ust: vblank_ust(state, msc) }
}
const schedule = (state, record) => {
  const marks = present_marks(state)
  const target = resolve_target(state, record, marks.get(record.window)?.msc ?? 0)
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
  const target = resolve_target(state, record, 0)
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
  if ((record.options & PRESENT_OPTION.Async) !== 0) {
    Promise.resolve().then(() => deliver_when_ready(state, record, null)).catch(report)
    return null
  }
  const target = schedule(state, record)
  return enqueue(state, target.ust, () => deliver_when_ready(state, record, target))
}
export const queue_present = (state, record) =>
  record.pixmap > 0 ? enqueue(state, now_us(), () => copy_pixmap(state, record)) : null
