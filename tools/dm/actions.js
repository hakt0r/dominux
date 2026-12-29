import { attempt } from '../../src/async.js'
import { DEFAULT_SESSION } from '../session/profile.js'
export const ACTIONS = Object.freeze(['login', 'reboot', 'poweroff', 'unavailable'])
export const DEFAULT_DISPLAY = 1
const SESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const as_value = (text) => attempt(() => JSON.parse(text))
const trim_line = (line) => line.trim()
const non_empty = (line) => line !== ''
const lines_of = (text) => String(text ?? '').split('\n').map(trim_line).filter(non_empty).reverse()
const is_action = (value) =>
  value instanceof Error || value === null || typeof value !== 'object' ? false : ACTIONS.includes(value.action)
export const valid_session = (value) => typeof value === 'string' && SESSION_PATTERN.test(value)
const valid_login = (value) =>
  typeof value.user === 'string' && value.user !== '' &&
  (value.session === undefined || value.session === null || valid_session(value.session))
const usable = (value) => {
  if (!is_action(value)) return null
  if (value.action !== 'login') return value
  return valid_login(value) ? value : null
}
export const parse_action = async (text) => {
  for (const line of lines_of(text)) {
    const action = usable(await as_value(line))
    if (action !== null) return action
  }
  return null
}
const id_of = (value) => (Number.isInteger(value) && value >= 0 ? value : null)
export const login_account = (action) => ({
  name: action.user,
  uid: id_of(action.uid),
  gid: id_of(action.gid),
})
export const login_profile = (action, fallback = DEFAULT_SESSION) =>
  valid_session(action?.session) ? action.session : fallback
const display_text = (raw) => String(raw).replace(/^:/, '').split('.')[0]
const display_number = (raw) => (/^\d+$/.test(display_text(raw)) ? Number.parseInt(display_text(raw), 10) : null)
export const display_of = (flags = {}, state = {}) => {
  const raw = flags.display ?? state.display ?? DEFAULT_DISPLAY
  return display_number(raw)
}
const graphical_mode = (greeter) => (greeter ? 'graphical' : 'unavailable')
export const select_mode = ({ flags = {}, state = {}, drm = false, greeter = false } = {}) => {
  if (flags.tui === true) return 'tui'
  if (flags.graphical === true) return graphical_mode(greeter)
  if (state.graphical === false) return 'tui'
  if (state.graphical === true) return graphical_mode(greeter)
  return drm && greeter ? 'graphical' : 'unavailable'
}
