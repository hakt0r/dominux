// frames — deliver wl_surface.frame and wp_presentation feedback on real vblanks.
// The Present clock anchors on DRM flip completions, so a target is the time of
// the next display refresh; the loop deadline comes from poll_timeout. A
// superseded commit discards its presentation feedback, and dmabuf releases
// wait for the presented frame instead of the commit tick.

import { clock_of, current_msc, vblank_ust } from '../backend/vblank.js'
import {
  discard_presentation,
  presentation_record,
  send_presentation,
  surface_outputs,
} from './presentation.js'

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
      record = {
        id,
        tokens: [],
        feedbacks: [],
        active: [],
        pendingRelease: [],
        until: null,
        committed: false,
      }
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

  const release_now = (buffer) => {
    if (typeof host?.release_buffer !== 'function') return null
    Promise.resolve(host.release_buffer(buffer)).catch(the_error)
    return null
  }

  const discard = (surface, feedback) => {
    const outputs = surface_outputs(state, surface)
    Promise.resolve(discard_presentation(host, feedback, outputs)).catch(the_error)
    return null
  }

  const output_of = (surface) => {
    const outputs = surface_outputs(state, surface)
    if (outputs.length === 0) return null
    return outputs[0]
  }

  const deliver = async (record, until) => {
    if (records.get(record.id) !== record) return null
    record.until = null
    const tokens = record.tokens.splice(0)
    const feedbacks = record.committed ? record.active.splice(0) : []
    const releases = record.pendingRelease.splice(0)
    record.committed = false
    const msc = msc_at(state, until)
    const ms = stamp(msc) | 0
    for (const token of tokens) await Promise.resolve(host.frame_done(record.id, token, ms)).catch(the_error)
    if (feedbacks.length > 0) {
      const outputs = surface_outputs(state, record.id)
      const outputId = output_of(record.id)
      const payload = presentation_record(state, mono_us_of(state, msc) * 1000, msc,
        outputId === null ? {} : { outputId })
      for (const feedback of feedbacks) await send_presentation(host, feedback, payload, outputs)
    }
    for (const buffer of releases) {
      if (typeof host?.release_buffer === 'function') await Promise.resolve(host.release_buffer(buffer)).catch(the_error)
    }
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

  const commit = (id, buffer = null) => {
    const record = record_of(id)
    if (record.active.length > 0) {
      for (const feedback of record.active.splice(0)) discard(record.id, feedback)
    }
    record.active = record.feedbacks.splice(0)
    record.committed = true
    if (buffer !== null && buffer !== undefined && buffer >= 0) {
      for (const previous of record.pendingRelease) {
        if (previous !== buffer) release_now(previous)
      }
      record.pendingRelease = [buffer]
    } else {
      for (const previous of record.pendingRelease) release_now(previous)
      record.pendingRelease = []
    }
    if (record.active.length > 0 || record.pendingRelease.length > 0) deadline_of(record)
    return null
  }

  const feedback = (id, feedback_id) => {
    record_of(id).feedbacks.push(feedback_id)
    return null
  }

  const forget = (id) => {
    const record = records.get(id)
    if (record === undefined) return null
    records.delete(id)
    for (const feedback_id of [...record.active, ...record.feedbacks]) discard(id, feedback_id)
    for (const buffer of record.pendingRelease) release_now(buffer)
    record.tokens.length = 0
    record.feedbacks.length = 0
    record.active.length = 0
    record.pendingRelease.length = 0
    record.until = null
    record.committed = false
    return null
  }

  const present = () => pump()

  install()
  return { request, commit, feedback, forget, present, pump, timeout, records, discard, release_now }
}
