// vblank — the Present clock. It anchors on real page-flip completions and
// extrapolates with the panel period between them, so MSC and UST agree with
// the kernel's vblank counter instead of a made-up 60 Hz timer.

const MICROS_PER_SECOND = 1000000
const DEFAULT_REFRESH = 60

export const refresh_of_mode = (mode) => {
  if (mode === null || mode === undefined || typeof mode !== 'object') return DEFAULT_REFRESH
  if (mode.vrefresh > 0) return mode.vrefresh
  if (mode.clock > 0 && mode.htotal > 0 && mode.vtotal > 0) {
    return (mode.clock * 1000) / (mode.htotal * mode.vtotal)
  }
  return DEFAULT_REFRESH
}

export const refresh_of = (state) => {
  const mode = state.backend?.kms?.mode ?? state.backend?.display?.outputs?.[0]?.mode
  return refresh_of_mode(mode)
}

export const period_of = (state) => Math.round(MICROS_PER_SECOND / refresh_of(state))

export const clock_of = (state) => {
  const period = period_of(state)
  const clock = state.presentClock
  if (clock !== undefined && clock !== null) {
    clock.period = period
    return clock
  }
  state.presentClock = { origin: 0, ust: Date.now() * 1000, period, real: false }
  return state.presentClock
}

export const record_vblank = (state, msc, ust) => {
  if (!(msc > 0) || !(ust > 0)) return null
  state.presentClock = { origin: msc, ust, period: period_of(state), real: true }
  return null
}

export const current_msc = (state, ust) => {
  const clock = clock_of(state)
  const elapsed = Math.max(0, ust - clock.ust)
  return clock.origin + Math.floor(elapsed / clock.period)
}

export const vblank_ust = (state, msc) => {
  const clock = clock_of(state)
  return clock.ust + (msc - clock.origin) * clock.period
}

export const align_msc = (msc, divisor, remainder = 0) => {
  if (!(divisor > 1)) return msc
  const phase = (((msc - remainder) % divisor) + divisor) % divisor
  return phase === 0 ? msc : msc + divisor - phase
}
