// actions — the graphical greeter protocol and the graphical/TUI choice. Pure:
// one JSON line goes in, a login or a session verb comes out.

export const ACTIONS = Object.freeze(['login', 'console', 'reboot', 'poweroff', 'unavailable'])
export const DEFAULT_DISPLAY = 1

const the_error = (error) => error

const as_value = (text) => Promise.resolve().then(() => JSON.parse(text)).catch(the_error)

const last_line = (text) =>
  String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .pop() ?? null

const usable = (value) => {
  if (value instanceof Error || value === null || typeof value !== 'object') return null
  if (!ACTIONS.includes(value.action)) return null
  if (value.action !== 'login') return value
  return typeof value.user === 'string' && value.user !== '' ? value : null
}

export const parse_action = async (text) => {
  const line = last_line(text)
  if (line === null) return null
  return usable(await as_value(line))
}

export const login_account = (action) => ({
  name: action.user,
  uid: Number.isInteger(action.uid) && action.uid >= 0 ? action.uid : null,
  gid: Number.isInteger(action.gid) && action.gid >= 0 ? action.gid : null,
})

export const display_of = (flags = {}, state = {}) => {
  const raw = flags.display ?? state.display ?? DEFAULT_DISPLAY
  const text = String(raw).replace(/^:/, '').split('.')[0]
  return /^\d+$/.test(text) ? Number.parseInt(text, 10) : null
}

export const select_mode = ({ flags = {}, state = {}, drm = false, greeter = false } = {}) => {
  if (flags.tui === true) return 'tui'
  if (flags.graphical === true) return greeter ? 'graphical' : 'tui'
  if (state.graphical === false) return 'tui'
  if (state.graphical === true) return greeter ? 'graphical' : 'tui'
  return drm && greeter ? 'graphical' : 'tui'
}
