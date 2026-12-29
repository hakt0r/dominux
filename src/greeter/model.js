import { login_result } from './protocol.js'
import { the_error } from '../async.js'
export const SERVICE = 'dominux'
const DEFAULT_USER = Object.freeze({ name: 'root', uid: 0, gid: 0, home: '/root', shell: '/bin/sh' })
const DEFAULT_SESSION = Object.freeze({ name: 'dominux', label: 'dominux', description: '' })
const DEFAULT_MESSAGE = 'Enter your password to sign in', MAX_PASSWORD = 256, MASK = '\u2022'
export const MENU_ITEMS = Object.freeze([
  Object.freeze({ action: 'reboot', label: 'Reboot' }),
  Object.freeze({ action: 'poweroff', label: 'Power off' }),
])

const wrap = (value, size) => ((value % size) + size) % size
const printable = (text) =>
  [...String(text ?? '')].filter((character) => character >= ' ' && character !== '\u007f').join('')
const users_of = (users) => (Array.isArray(users) && users.length > 0 ? users.slice() : [DEFAULT_USER])
const sessions_of = (sessions) =>
  (Array.isArray(sessions) && sessions.length > 0 ? sessions.slice() : [DEFAULT_SESSION])
const index_of = (index, count) => {
  const value = Number(index)
  return Number.isInteger(value) ? wrap(value, count) : 0
}
const session_index_of = (sessions, index, name) => {
  if (typeof name === 'string' && name !== '') {
    const found = sessions.findIndex((entry) => entry?.name === name)
    if (found >= 0) return found
  }
  return index_of(index, sessions.length)
}
export const create_model = (
  { users = [], index = 0, sessions = [], sessionIndex = 0, session = null, message = DEFAULT_MESSAGE } = {},
) => {
  const list = users_of(users), choices = sessions_of(sessions)
  return {
    users: list,
    index: index_of(index, list.length),
    sessions: choices,
    sessionIndex: session_index_of(choices, sessionIndex, session),
    password: '',
    busy: false,
    menu: false,
    menuIndex: 0,
    message,
    tone: 'dim',
  }
}
export const current_user = (model) => model.users[model.index] ?? model.users[0] ?? DEFAULT_USER
export const current_session = (model) =>
  model.sessions[model.sessionIndex] ?? model.sessions[0] ?? DEFAULT_SESSION
export const masked_of = (password) => MASK.repeat([...String(password ?? '')].length)
const clear_error = (model) => {
  if (model.tone !== 'bad') return false
  model.message = ''
  model.tone = 'dim'
  return true
}
export const cycle_user = (model, delta = 1) => {
  if (model.busy || model.users.length <= 1) return false
  model.index = wrap(model.index + Math.trunc(delta), model.users.length)
  model.password = ''
  model.menu = false
  model.message = DEFAULT_MESSAGE
  model.tone = 'dim'
  return true
}
export const cycle_session = (model, delta = 1) => {
  if (model.busy || model.menu || model.sessions.length <= 1) return false
  model.sessionIndex = wrap(model.sessionIndex + Math.trunc(delta), model.sessions.length)
  clear_error(model)
  return true
}
export const type_text = (model, text) => {
  const clean = printable(text)
  if (model.busy || model.menu || model.password.length >= MAX_PASSWORD || clean === '') return false
  model.password = (model.password + clean).slice(0, MAX_PASSWORD)
  clear_error(model)
  return true
}
export const backspace = (model) => {
  if (model.busy || model.menu || model.password === '') return false
  model.password = model.password.slice(0, -1)
  clear_error(model)
  return true
}
export const clear_input = (model) => {
  if (model.password === '') return clear_error(model)
  model.password = ''
  clear_error(model)
  return true
}
const toggle_menu = (model) => {
  if (model.busy) return false
  model.menu = !model.menu
  model.menuIndex = 0
  model.message = ''
  model.tone = 'dim'
  return true
}
const close_menu = (model) => {
  if (model.menu !== true) return false
  model.menu = false
  return true
}
const move_menu = (model, delta) => {
  if (model.menu !== true) return false
  model.menuIndex = wrap(model.menuIndex + Math.trunc(delta), MENU_ITEMS.length)
  return true
}
const menu_choice = (model) => MENU_ITEMS[model.menuIndex]?.action ?? MENU_ITEMS[0].action
export const begin_submit = (model) => {
  if (model.busy || model.menu) return null
  const user = current_user(model), password = model.password
  model.password = ''
  model.busy = true
  model.message = 'verifying…'
  model.tone = 'warn'
  return { user, password }
}
const denial_text = (reply) => {
  const message = String(reply?.message ?? ''), name = String(reply?.name ?? '')
  if (message === '') return name === '' ? 'authentication failed' : name
  return name === '' || name === message ? message : `${message} (${name})`
}
export const finish_submit = (model, reply) => {
  model.busy = false
  if (reply instanceof Error) {
    model.message = `authentication unavailable: ${reply.message}`
    model.tone = 'bad'
    return { result: null, error: reply }
  }
  if (reply?.ok === true) {
    const user = current_user(model), session = current_session(model)
    model.message = ''
    model.tone = 'good'
    return {
      result: login_result({
        user: user.name,
        uid: user.uid ?? 0,
        gid: user.gid ?? 0,
        session: session.name,
      }),
      error: null,
    }
  }
  model.message = denial_text(reply)
  model.tone = 'bad'
  return { result: null, error: null }
}
export const submit = async (model, verify) => {
  const payload = begin_submit(model)
  if (payload === null) return { result: null, error: null }
  const reply = await Promise.resolve().then(() =>
    verify({ user: payload.user.name, password: payload.password, service: SERVICE })
  ).catch(the_error)
  payload.password = ''
  return finish_submit(model, reply)
}
const idle = () => ({ changed: false, action: null, submit: false }),
  changed = (value) => ({ changed: value, action: null, submit: false }),
  act = (action) => ({ changed: true, action, submit: false })
export const apply_key = (model, key) => {
  if (key === null || key === undefined || model.busy) return idle()
  switch (key.type) {
    case 'char':
      return changed(type_text(model, key.text))
    case 'backspace':
      return changed(backspace(model))
    case 'user':
      return changed(cycle_user(model, key.delta ?? 1))
    case 'session':
      return changed(cycle_session(model, key.delta ?? 1))
    case 'move':
      return changed(model.menu ? move_menu(model, key.delta ?? 1) : cycle_user(model, key.delta ?? 1))
    case 'power':
      return changed(toggle_menu(model))
    case 'escape':
      return changed(model.menu ? close_menu(model) : clear_input(model))
    case 'submit':
      return model.menu ? act({ action: menu_choice(model) }) : { changed: false, action: null, submit: true }
    default:
      return idle()
  }
}
