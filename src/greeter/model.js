// model — the sign-in state machine. Keys and PAM replies in, a new state plus
// an optional action out. The password lives in this record for one submit and
// is dropped before verification starts.

import { login_result } from './protocol.js'

export const SERVICE = 'dominux'
const DEFAULT_USER = Object.freeze({ name: 'root', uid: 0, gid: 0, home: '/root', shell: '/bin/sh' })
const DEFAULT_MESSAGE = 'Enter your password to sign in'
const MAX_PASSWORD = 256
const MASK = '\u2022'

export const MENU_ITEMS = Object.freeze([
  Object.freeze({ action: 'reboot', label: 'Reboot' }),
  Object.freeze({ action: 'poweroff', label: 'Power off' }),
])

const the_error = (error) => error
const wrap = (value, size) => ((value % size) + size) % size
const printable = (text) =>
  [...String(text ?? '')].filter((character) => character >= ' ' && character !== '\u007f').join('')

const users_of = (users) => (Array.isArray(users) && users.length > 0 ? users.slice() : [DEFAULT_USER])

const index_of = (index, count) => {
  const value = Number(index)
  return Number.isInteger(value) ? wrap(value, count) : 0
}

export const create_model = ({ users = [], index = 0, message = DEFAULT_MESSAGE } = {}) => {
  const list = users_of(users)
  return {
    users: list,
    index: index_of(index, list.length),
    password: '',
    busy: false,
    menu: false,
    menuIndex: 0,
    message,
    tone: 'dim',
  }
}

export const current_user = (model) => model.users[model.index] ?? model.users[0] ?? DEFAULT_USER

export const masked_of = (password) => MASK.repeat([...String(password ?? '')].length)

export const cycle_user = (model, delta = 1) => {
  if (model.busy || model.users.length <= 1) return false
  model.index = wrap(model.index + Math.trunc(delta), model.users.length)
  model.password = ''
  model.menu = false
  model.message = DEFAULT_MESSAGE
  model.tone = 'dim'
  return true
}

const clear_error = (model) => {
  if (model.tone !== 'bad') return
  model.message = ''
  model.tone = 'dim'
}

export const type_text = (model, text) => {
  if (model.busy || model.menu || model.password.length >= MAX_PASSWORD) return false
  const clean = printable(text)
  if (clean === '') return false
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

export const toggle_menu = (model) => {
  if (model.busy) return false
  model.menu = !model.menu
  model.menuIndex = 0
  model.message = ''
  model.tone = 'dim'
  return true
}

export const close_menu = (model) => {
  if (model.menu !== true) return false
  model.menu = false
  return true
}

export const move_menu = (model, delta) => {
  if (model.menu !== true) return false
  model.menuIndex = wrap(model.menuIndex + Math.trunc(delta), MENU_ITEMS.length)
  return true
}

export const menu_choice = (model) => MENU_ITEMS[model.menuIndex]?.action ?? MENU_ITEMS[0].action

const menu_action = (model) => ({ action: menu_choice(model) })

export const begin_submit = (model) => {
  if (model.busy || model.menu) return null
  const user = current_user(model)
  const password = model.password
  model.password = ''
  model.busy = true
  model.message = 'verifying…'
  model.tone = 'warn'
  return { user, password }
}

const denial_text = (reply) => {
  const message = String(reply?.message ?? '')
  const name = String(reply?.name ?? '')
  if (message === '') return name === '' ? 'authentication failed' : name
  if (name === '' || name === message) return message
  return `${message} (${name})`
}

export const finish_submit = (model, reply) => {
  model.busy = false
  if (reply instanceof Error) {
    model.message = `authentication unavailable: ${reply.message}`
    model.tone = 'bad'
    return { result: null, error: reply }
  }
  if (reply?.ok === true) {
    const user = current_user(model)
    model.message = ''
    model.tone = 'good'
    return { result: login_result({ user: user.name, uid: user.uid ?? 0, gid: user.gid ?? 0 }), error: null }
  }
  model.message = denial_text(reply)
  model.tone = 'bad'
  return { result: null, error: null }
}

export const submit = async (model, verify) => {
  const payload = begin_submit(model)
  if (payload === null) return { result: null, error: null }
  const reply = await Promise.resolve()
    .then(() => verify({ user: payload.user.name, password: payload.password, service: SERVICE }))
    .catch(the_error)
  payload.password = ''
  return finish_submit(model, reply)
}

const idle = () => ({ changed: false, action: null, submit: false })

const changed = (value) => ({ changed: value, action: null, submit: false })

const act = (action) => ({ changed: true, action, submit: false })

export const apply_key = (model, key) => {
  if (key === null || key === undefined || model.busy) return idle()
  switch (key.type) {
    case 'char': return changed(type_text(model, key.text))
    case 'backspace': return changed(backspace(model))
    case 'user': return changed(cycle_user(model, key.delta ?? 1))
    case 'move': return changed(model.menu ? move_menu(model, key.delta ?? 1) : cycle_user(model, key.delta ?? 1))
    case 'power': return changed(toggle_menu(model))
    case 'escape': return model.menu ? changed(close_menu(model)) : act({ action: 'console' })
    case 'submit': return model.menu ? act(menu_action(model)) : { changed: false, action: null, submit: true }
    default: return idle()
  }
}
