// frames — deliver wl_surface.frame and wp_presentation feedback on real vblanks.
// The Present clock anchors on DRM flip completions, so a target is the time of
// the next display refresh; the loop deadline comes from poll_timeout.

import { clock_of, current_msc, vblank_ust } from '../backend/vblank.js'
import { presentation_record, send_presentation } from './presentation.js'

const the_error = (error) => error

const mono_offset = (state) => {
  const offset = Number(state.backend?.monoOffset)
  return Number.isFinite(offset) && offset > 0 ? offset : 0
}

export const mono_us_of = (state, msc) => vblank_ust(state, msc) - mono_offset(state)

// The frame index of the vblank nearest `ust`. A flip re-anchors the clock, so
// the index of an already-scheduled target must be read from its time, never
// carried across the re-anchor.
const msc_at = (state, ust) => {
  const clock = clock_of(state)
  return clock.origin + Math.round((ust - clock.ust) / clock.period)
}

export const create_frame_clock = (state, host, { now = () => Date.now() * 1000 } = {}) => {
  const records = new Map()

  const record_of = (id) => {
    let record = records.get(id)
    if (record === undefined) {
      record = { id, tokens: [], feedbacks: [], until: null, committed: false }
      records.set(id, record)
    }
    return record
  }

  const stamp = (msc) => Math.floor(mono_us_of(state, msc) / 1000) >>> 0

  const deadline_of = (record) => {
    if (record.until !== null) return record.until
    record.until = vblank_ust(state, current_msc(state, now()) + 1)
    return record.until
  }

  const deliver = async (record, until) => {
    if (records.get(record.id) !== record) return null
    record.until = null
    const tokens = record.tokens.splice(0)
    const feedbacks = record.committed ? record.feedbacks.splice(0) : []
    record.committed = false
    const msc = msc_at(state, until)
    const ms = stamp(msc) | 0
    for (const token of tokens) await host.frame_done(record.id, token, ms).catch(the_error)
    if (feedbacks.length === 0) return null
    const payload = presentation_record(state, mono_us_of(state, msc) * 1000, msc)
    for (const feedback of feedbacks) await send_presentation(host, feedback, payload)
    return null
  }

  const pump = async () => {
    const at = now()
    for (const record of [...records.values()]) {
      if (record.until === null || at < record.until) continue
      await deliver(record, record.until)
    }
    return null
  }

  const timeout = (now_ms) => {
    let earliest = Infinity
    for (const record of records.values()) {
      if (record.until !== null) earliest = Math.min(earliest, record.until)
    }
    if (earliest === Infinity) return Infinity
    return Math.max(0, Math.ceil((earliest - now_ms * 1000) / 1000))
  }

  const install = () => {
    const display = state.backend?.display
    if (display !== null && display !== undefined && typeof display.poll_timeout === 'function') {
      const previous = display.poll_timeout
      display.poll_timeout = (target, now_ms) => {
        const requested = previous(target, now_ms)
        const due = timeout(now_ms)
        return Number.isFinite(requested) ? Math.min(requested, due) : due
      }
    }
    const previous = state.flushReadbacks
    state.flushReadbacks = async (target) => {
      await pump()
      return typeof previous === 'function' ? previous(target) : null
    }
    return null
  }

  const request = (id, token) => {
    const record = record_of(id)
    record.tokens.push(token)
    deadline_of(record)
    return null
  }

  const commit = (id) => {
    const record = record_of(id)
    record.committed = true
    if (record.feedbacks.length > 0) deadline_of(record)
    return null
  }

  const feedback = (id, feedback_id) => {
    record_of(id).feedbacks.push(feedback_id)
    return null
  }

  const forget = (id) => {
    records.delete(id)
    return null
  }

  const present = () => pump()

  install()
  return { request, commit, feedback, forget, present, pump, timeout, records }
}
