const SEAT_PATH = '/org/freedesktop/login1/seat/seat1'
const SESSION_PATH = '/org/freedesktop/login1/session/c2'

const seat_props = (overrides = {}) =>
  new Map([
    ['Id', 'seat1'],
    ['ActiveSession', ['c2', SESSION_PATH]],
    ['Sessions', [['c2', SESSION_PATH], ['c3', '/org/freedesktop/login1/session/c3']]],
    ['CanGraphical', true],
    ['CanMultiSession', true],
    ...Object.entries(overrides),
  ])

const session_props = (overrides = {}) =>
  new Map([
    ['Seat', ['seat1', SEAT_PATH]],
    ['VTNr', 2],
    ['Display', ':2'],
    ['Active', true],
    ['State', 'active'],
    ['User', [1000, '/org/freedesktop/login1/user/_1000']],
    ['Remote', false],
    ...Object.entries(overrides),
  ])

const fake_bus = (config = {}) => {
  const calls = []
  const handlers = []
  const properties = config.properties ?? new Map()
  const replies = config.replies ?? new Map()
  return {
    calls,
    handlers,
    async call(request) {
      calls.push(request)
      const reply = replies.get(request.member)
      if (typeof reply === 'function') return reply(request)
      if (reply instanceof Error) return reply
      if (reply !== undefined) return reply
      return new Error(`unexpected ${request.member}`)
    },
    async get_property(request) {
      calls.push({ ...request, member: 'get_property' })
      const value = properties instanceof Map ? properties.get(request.name) : properties[request.name]
      if (value instanceof Error) return value
      if (value === undefined) return new Error(`missing property ${request.name}`)
      return value
    },
    on(rule, handler) {
      const entry = { rule, handler, active: true }
      handlers.push(entry)
      return () => {
        entry.active = false
      }
    },
  }
}

export { fake_bus, SEAT_PATH, seat_props, SESSION_PATH, session_props }
