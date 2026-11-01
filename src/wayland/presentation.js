// presentation — encode wp_presentation feedback from the server's vblank clock.

import { refresh_of } from '../backend/vblank.js'

const NSEC_PER_SECOND = 1000000000
const TWO32 = 0x100000000

export const PRESENTATION_CLOCK_MONOTONIC = 1
export const PRESENTATION_FLAGS_VSYNC = 1

const the_error = (error) => error

export const refresh_nsec_of = (state) => Math.round(NSEC_PER_SECOND / refresh_of(state))

const split = (value) => ({
  hi: Math.floor(value / TWO32) >>> 0,
  lo: (value % TWO32) >>> 0,
})

export const split_time = (mono_nsec) => {
  const seconds = Math.floor(mono_nsec / NSEC_PER_SECOND)
  const time = split(seconds)
  return { tv_sec_hi: time.hi, tv_sec_lo: time.lo, tv_nsec: (mono_nsec % NSEC_PER_SECOND) >>> 0 }
}

export const presentation_record = (state, mono_nsec, sequence) => {
  const time = split_time(mono_nsec)
  const seq = split(sequence)
  return {
    ...time,
    refresh: refresh_nsec_of(state),
    seq_hi: seq.hi,
    seq_lo: seq.lo,
    flags: PRESENTATION_FLAGS_VSYNC,
  }
}

export const send_presentation = (host, feedback, record) => {
  if (typeof host.presentation_done !== 'function') return Promise.resolve(null)
  return host
    .presentation_done(
      feedback,
      record.tv_sec_hi | 0,
      record.tv_sec_lo | 0,
      record.tv_nsec | 0,
      record.refresh | 0,
      record.seq_hi | 0,
      record.seq_lo | 0,
      record.flags | 0,
    )
    .catch(the_error)
}
