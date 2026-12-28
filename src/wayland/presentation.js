// presentation — encode wp_presentation feedback from the server's vblank clock
// and per-output refresh, with sync_output and discarded helpers.

import { refresh_of } from '../backend/vblank.js'
import { head_outputs } from './outputs.js'

const NSEC_PER_SECOND = 1000000000
const MHZ_PER_HZ = 1000
const TWO32 = 0x100000000

export const PRESENTATION_CLOCK_MONOTONIC = 1
export const PRESENTATION_FLAGS_VSYNC = 1

const the_error = (error) => error

export const refresh_nsec_of = (state) => Math.round(NSEC_PER_SECOND / refresh_of(state))

export const refresh_nsec_for_output = (state, outputId) => {
  const record = head_outputs(state).find((entry) => entry.id === outputId) ?? null
  if (record === null || !(record.refresh > 0)) return refresh_nsec_of(state)
  return Math.round((NSEC_PER_SECOND * MHZ_PER_HZ) / record.refresh)
}

const split = (value) => ({
  hi: Math.floor(value / TWO32) >>> 0,
  lo: (value % TWO32) >>> 0,
})

export const split_time = (mono_nsec) => {
  const seconds = Math.floor(mono_nsec / NSEC_PER_SECOND)
  const time = split(seconds)
  return { tv_sec_hi: time.hi, tv_sec_lo: time.lo, tv_nsec: (mono_nsec % NSEC_PER_SECOND) >>> 0 }
}

export const presentation_record = (state, mono_nsec, sequence, options = {}) => {
  const opts = typeof options === 'number' ? { outputId: options } : (options ?? {})
  const time = split_time(mono_nsec)
  const seq = split(sequence)
  const refresh = Number.isFinite(opts.refresh) && opts.refresh > 0
    ? Math.round(opts.refresh)
    : Number.isInteger(opts.outputId)
      ? refresh_nsec_for_output(state, opts.outputId)
      : refresh_nsec_of(state)
  return {
    ...time,
    refresh,
    seq_hi: seq.hi,
    seq_lo: seq.lo,
    flags: PRESENTATION_FLAGS_VSYNC,
  }
}

export const surface_outputs = (state, surfaceId) => {
  const entry = state?.waylandSurfaces?.get?.(surfaceId) ?? null
  const outputs = entry?.outputs
  if (outputs === null || outputs === undefined) return []
  return [...outputs].filter((id) => Number.isInteger(id))
}

export const sync_outputs = async (host, feedback, outputs) => {
  if (typeof host?.presentation_sync_output !== 'function') return null
  for (const output of outputs ?? []) {
    await Promise.resolve(host.presentation_sync_output(feedback, output)).catch(the_error)
  }
  return null
}

export const discard_presentation = async (host, feedback, outputs = []) => {
  const pending = []
  if (typeof host?.presentation_sync_output === 'function')
    for (const output of outputs ?? [])
      pending.push(Promise.resolve(host.presentation_sync_output(feedback, output)).catch(the_error))
  const discarded = typeof host?.presentation_discarded === 'function'
    ? Promise.resolve(host.presentation_discarded(feedback)).catch(the_error)
    : Promise.resolve(null)
  await Promise.all(pending)
  return discarded
}

export const send_presentation = async (host, feedback, record, outputs = null) => {
  const pending = []
  if (typeof host?.presentation_sync_output === 'function')
    for (const output of outputs ?? [])
      pending.push(Promise.resolve(host.presentation_sync_output(feedback, output)).catch(the_error))
  const presented = typeof host?.presentation_done === 'function'
    ? Promise.resolve(host.presentation_done(
      feedback,
      record.tv_sec_hi | 0,
      record.tv_sec_lo | 0,
      record.tv_nsec | 0,
      record.refresh | 0,
      record.seq_hi | 0,
      record.seq_lo | 0,
      record.flags | 0,
    )).catch(the_error)
    : Promise.resolve(null)
  await Promise.all(pending)
  return presented
}
