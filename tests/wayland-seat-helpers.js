// wayland-seat — keycode translation, modifier mapping, surface hit testing,
// focus gating, scroll routing and cleanup against a recording host.

import { create_seat } from '../src/wayland/seat.js'
import { scroll } from '../src/server/input.js'

const recorder = ({ supported = [] } = {}) => {
  const calls = []
  const has = new Set(supported)
  return {
    calls,
    now: () => 1000,
    has: (name) => has.has(name),
    call(name, ...args) {
      calls.push([name, ...args])
      return 0
    },
  }
}

const surface = (id, x, y, width, height, extra = {}) => ({
  id,
  window: 0x300 + id,
  x,
  y,
  width,
  height,
  mapped: true,
  ...extra,
})

const focused = (options) => {
  const host = recorder(options)
  const seat = create_seat(host)
  seat.focus(7)
  host.calls.length = 0
  return { host, seat }
}

const pointer_focused = () => {
  const host = recorder()
  const seat = create_seat(host)
  seat.pointer_enter(7, 0, 0)
  host.calls.length = 0
  return { host, seat }
}

export { focused, pointer_focused, recorder, surface }
