import { uniform_cvolume } from './sample.js'
const PRESET_FRAMES = Object.freeze({ low: 64, normal: 128, relaxed: 256 })
const PERIOD_MULTIPLIER = 8, DEFAULT_FRAMES = 3, DEFAULT_RATE = 48000, INVALID_U32 = 0xffffffff
export const resolve_attr = (value, fallback) =>
  value === INVALID_U32 || value === undefined || value === null ? fallback : value
export const period_frames_for = (config = {}) => {
  const frames = PRESET_FRAMES[config.latency_preset ?? 'normal'] ?? PRESET_FRAMES.normal
  return frames * PERIOD_MULTIPLIER
}
export const configured_latency = (spec, frames) => Math.round((frames * 1_000_000) / (spec.rate || DEFAULT_RATE))
export const default_playback_attr = (sample_spec, frame_size, config = {}) => {
  const minreq = period_frames_for(config) * frame_size
  const tlength = minreq * DEFAULT_FRAMES
  return { maxlength: tlength * 4, tlength, prebuf: tlength, minreq }
}
export const default_record_attr = (sample_spec, frame_size, config = {}) => {
  const fragsize = period_frames_for(config) * frame_size
  return { maxlength: fragsize * 4, fragsize }
}
export const playback_attr = (requested, sample_spec, frame_size, config = {}) => {
  const defaults = default_playback_attr(sample_spec, frame_size, config)
  const out = {}
  for (const key of ['maxlength', 'tlength', 'prebuf', 'minreq']) out[key] = resolve_attr(requested[key], defaults[key])
  return out
}
export const record_attr = (requested, sample_spec, frame_size, config = {}) => {
  const defaults = default_record_attr(sample_spec, frame_size, config)
  return {
    maxlength: resolve_attr(requested.maxlength, defaults.maxlength),
    fragsize: resolve_attr(requested.fragsize, defaults.fragsize),
  }
}
export const expand_cvolume = (cvolume, channels) => {
  if (cvolume === null || cvolume === undefined) return new Error('audio: missing cvolume')
  if (cvolume.channels === channels) return { channels, values: [...cvolume.values] }
  if (cvolume.channels === 1) return uniform_cvolume(channels, cvolume.values[0])
  return new Error('audio: cvolume channels do not match sample spec')
}
