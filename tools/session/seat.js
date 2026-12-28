import { env } from 'rt:io'
import { VT_MODES } from '../../src/seat/model.js'
export const SEAT_ENV_KEYS = Object.freeze([
  'DOMINUX_SEAT',
  'XDG_SEAT',
  'DOMINUX_SEAT_CARDS',
  'DOMINUX_SEAT_OUTPUTS',
  'DOMINUX_SEAT_INPUTS',
  'DOMINUX_SEAT_AUTH_DIR',
  'DOMINUX_DISPLAY',
  'DOMINUX_VT',
  'XDG_VTNR',
  'DOMINUX_VT_MODE',
  'DOMINUX_VT_ACTIVATE',
  'DOMINUX_LEASE_FD',
  'DOMINUX_LEASE_SOCKET',
  'DOMINUX_SEAT_LEASE',
  'DOMINUX_SESSION_ID',
  'XAUTHORITY',
  'DOMINUX_OWN_SERVER',
  'DOMINUX_FAST_SWITCH',
])
const TRUE_WORDS = new Set(['1', 'true', 'yes', 'on'])
const FALSE_WORDS = new Set(['0', 'false', 'no', 'off'])
const nonempty = (value) => typeof value === 'string' && value !== ''
const nonempty_list = (value) => Array.isArray(value) && value.length > 0
const text_of = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
const list_of = (value) => {
  if (Array.isArray(value)) return value.map((entry) => String(entry).trim()).filter(Boolean)
  const text = text_of(value)
  if (text === null) return null
  const items = text.split(',').map((entry) => entry.trim()).filter(Boolean)
  return items.length === 0 ? null : items
}
const int_of = (value, minimum) => {
  if (value === undefined || value === null || value === '') return null
  const number = typeof value === 'number' ? value : Number(String(value).trim())
  return Number.isInteger(number) && number >= minimum ? number : null
}
const bool_of = (value) => {
  if (typeof value === 'boolean') return value
  const text = String(value ?? '').trim().toLowerCase()
  if (TRUE_WORDS.has(text)) return true
  if (FALSE_WORDS.has(text)) return false
  return null
}
const flag_on = (value) => value === true || (typeof value === 'string' && bool_of(value) === true)
export const seat_env_values = (read = env) => Object.fromEntries(SEAT_ENV_KEYS.map((key) => [key, read(key)]))
const seat_name = (flags, read) => text_of(flags.seat) ?? read('DOMINUX_SEAT') ?? read('XDG_SEAT')
const list_flag = (value, read, key) => list_of(value) ?? list_of(read(key))
const vt_flag = (flags, read) => {
  const raw = flags.vt ?? read('DOMINUX_VT') ?? read('XDG_VTNR')
  return text_of(raw) === 'none' ? null : int_of(raw, 1)
}
const vt_mode = (flags, read) => {
  const raw = text_of(flags.vtMode) ?? read('DOMINUX_VT_MODE')
  return VT_MODES.includes(raw) ? raw : null
}
const auto_flag = (flags, read) =>
  flag_on(flags.noAutoActivate) ? false : bool_of(flags.autoActivate ?? read('DOMINUX_VT_ACTIVATE'))
const seat_fields = (flags, read) => ({
  seat: seat_name(flags, read),
  cards: list_flag(flags.cards ?? flags.card, read, 'DOMINUX_SEAT_CARDS'),
  outputs: list_flag(flags.outputs ?? flags.output, read, 'DOMINUX_SEAT_OUTPUTS'),
  inputs: list_flag(flags.inputs ?? flags.input, read, 'DOMINUX_SEAT_INPUTS'),
  vt: vt_flag(flags, read),
  vtMode: vt_mode(flags, read),
  autoActivate: auto_flag(flags, read),
  authFile: text_of(flags.auth ?? flags.authFile) ?? read('XAUTHORITY'),
  authDir: text_of(flags.authDir) ?? read('DOMINUX_SEAT_AUTH_DIR'),
  displayFile: text_of(flags.displayFile) ?? read('DOMINUX_DISPLAY'),
})
const lease_fields = (flags, read) => ({
  leaseFd: int_of(flags.leaseFd ?? read('DOMINUX_LEASE_FD'), 0),
  leaseSocket: text_of(flags.leaseSocket) ?? read('DOMINUX_LEASE_SOCKET'),
  leaseRequested: flag_on(flags.lease) || bool_of(read('DOMINUX_SEAT_LEASE')) === true,
  ownServer: flag_on(flags.ownServer) || read('DOMINUX_OWN_SERVER') === '1',
  fastSwitch: flag_on(flags.park) || flag_on(flags.fastSwitch) || read('DOMINUX_FAST_SWITCH') === '1',
  sessionId: read('DOMINUX_SESSION_ID'),
})
export const seat_hook = (flags = {}, environment = {}) => {
  const read = (key) => text_of(environment?.[key])
  return { ...seat_fields(flags, read), ...lease_fields(flags, read) }
}
const ARG_RULES = [
  (hook) => (nonempty(hook.seat) ? ['-seat', hook.seat] : []),
  (hook) => (nonempty_list(hook.cards) ? ['-cards', hook.cards.join(',')] : []),
  (hook) => (nonempty_list(hook.outputs) ? ['-outputs', hook.outputs.join(',')] : []),
  (hook) => (nonempty_list(hook.inputs) ? ['-input', hook.inputs.join(',')] : []),
  (hook) => (Number.isInteger(hook.vt) && hook.vt >= 1 ? ['-vt', String(hook.vt)] : []),
  (hook) => (nonempty(hook.vtMode) ? ['-vt-mode', hook.vtMode] : []),
  (hook) => (hook.autoActivate === false ? ['-no-auto-activate'] : []),
  (hook) => (nonempty(hook.authFile) ? ['-auth', hook.authFile] : []),
  (hook) => (nonempty(hook.authDir) ? ['-auth-dir', hook.authDir] : []),
  (hook) => (nonempty(hook.displayFile) ? ['-display-file', hook.displayFile] : []),
  (hook) => (Number.isInteger(hook.leaseFd) && hook.leaseFd >= 0 ? ['-lease-fd', String(hook.leaseFd)] : []),
  (hook) => (nonempty(hook.leaseSocket) ? ['-lease-socket', hook.leaseSocket] : []),
  (hook) => (hook.leaseRequested === true ? ['-lease'] : []),
]
export const seat_server_args = (hook = {}) => ARG_RULES.flatMap((rule) => rule(hook))
const ENV_RULES = [
  (hook) => (nonempty(hook.seat) ? { DOMINUX_SEAT: hook.seat, XDG_SEAT: hook.seat } : {}),
  (hook) => (nonempty_list(hook.cards) ? { DOMINUX_SEAT_CARDS: hook.cards.join(',') } : {}),
  (hook) => (nonempty_list(hook.outputs) ? { DOMINUX_SEAT_OUTPUTS: hook.outputs.join(',') } : {}),
  (hook) => (nonempty_list(hook.inputs) ? { DOMINUX_SEAT_INPUTS: hook.inputs.join(',') } : {}),
  (hook) => Number.isInteger(hook.vt) && hook.vt >= 1 ? { XDG_VTNR: String(hook.vt), DOMINUX_VT: String(hook.vt) } : {},
  (hook) => (nonempty(hook.vtMode) ? { DOMINUX_VT_MODE: hook.vtMode } : {}),
  (hook) => (hook.autoActivate === false ? { DOMINUX_VT_ACTIVATE: '0' } : {}),
  (hook) => (nonempty(hook.authDir) ? { DOMINUX_SEAT_AUTH_DIR: hook.authDir } : {}),
  (hook) => (nonempty(hook.displayFile) ? { DOMINUX_DISPLAY: hook.displayFile } : {}),
  (hook) => (Number.isInteger(hook.leaseFd) && hook.leaseFd >= 0 ? { DOMINUX_LEASE_FD: String(hook.leaseFd) } : {}),
  (hook) => (nonempty(hook.leaseSocket) ? { DOMINUX_LEASE_SOCKET: hook.leaseSocket } : {}),
  (hook) => (hook.leaseRequested === true ? { DOMINUX_SEAT_LEASE: '1' } : {}),
  (hook) => (nonempty(hook.authFile) ? { XAUTHORITY: hook.authFile } : {}),
  (hook) => (nonempty(hook.sessionId) ? { DOMINUX_SESSION_ID: hook.sessionId } : {}),
]
export const seat_server_env = (hook = {}) => Object.assign({}, ...ENV_RULES.map((rule) => rule(hook)))
