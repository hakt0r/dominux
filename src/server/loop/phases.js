import { FOCUS } from 'rt:x11/server/protocol/opcodes.js'
import { primary_head } from '../../backend/head-model.js'
import { tick_seat_discovery } from '../discovery.js'
import { pump_repeat } from './repeat.js'
export const PHASE = Object.freeze({
  poll: 0,
  accept: 1,
  read: 2,
  wayland_dispatch: 3,
  drain: 4,
  repeat: 5,
  scale: 6,
  present: 7,
  wayland_present: 8,
  damage: 9,
  pump: 10,
  clients: 11,
  reap: 12,
  readback: 13,
})
export const PHASE_NAMES = Object.freeze([
  'poll.wait',
  'clients.accept',
  'clients.read',
  'wayland.dispatch',
  'display.drain',
  'input.repeat',
  'scale.check',
  'display.present',
  'wayland.present',
  'damage.flush',
  'flush.pump',
  'flush.client',
  'reap',
  'flush.readback',
])
const screen_box = (state) => {
  const head = primary_head(state.backend)
  if (head != null && head.width > 0 && head.height > 0) {
    return { x: head.x ?? 0, y: head.y ?? 0, width: head.width, height: head.height }
  }
  return { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
}
const splash_damage = (state) => {
  const splash = state.splash
  if (splash == null) return null
  splash.tick?.(Date.now())
  if (splash.version === state.splashDamageVersion) return null
  state.splashDamageVersion = splash.version
  const backend = state.backend
  if (backend == null || backend.headless === true) return null
  if (Array.isArray(state.pendingDamage) === false) return null
  state.pendingDamage.push({ drawable: state.screen.root, ...screen_box(state) })
  state.flushRequested = true
  return null
}
const captures_keys = (state) => state.splash?.captures_keys?.() === true
const drain_phase = async (state, display) => {
  await tick_seat_discovery(state)
  if (!captures_keys(state)) return display.drain(state)
  const keyboard = state.input.keyboard, focus = keyboard.focus, seat = state.waylandSeat
  keyboard.focus = FOCUS.None
  state.waylandSeat = null
  try {
    return await display.drain(state)
  } finally {
    keyboard.focus = focus
    state.waylandSeat = seat
  }
}
const readback_pending = (state) => (state.pendingReadbacks?.length ?? 0) > 0
export const build_phases = (state, display, wayland) => {
  const pump_phase = () => state.flushReadbacks?.(state)
  const early_pump = () => (readback_pending(state) ? null : pump_phase())
  const late_readback = () => (readback_pending(state) ? pump_phase() : null), phases = []
  if (wayland !== null) phases.push({ slot: PHASE.wayland_dispatch, run: () => wayland.dispatch(state) })
  phases.push(
    { slot: PHASE.drain, run: () => drain_phase(state, display) },
    { slot: PHASE.repeat, run: () => pump_repeat(state, Date.now()) },
    { slot: PHASE.scale, run: () => state.scaleTick?.(state) },
    { slot: PHASE.pump, run: early_pump },
    {
      slot: PHASE.present,
      run: () => {
        splash_damage(state)
        return display.present(state)
      },
    },
  )
  if (wayland !== null) phases.push({ slot: PHASE.wayland_present, run: () => wayland.present?.() })
  phases.push({ slot: PHASE.damage, run: () => state.damageFlush?.(state) }, {
    slot: PHASE.readback,
    run: late_readback,
  })
  return phases
}
