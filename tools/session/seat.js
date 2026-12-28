// seat — the session-side seat/VT/lease hook. Pure: flags and the DM seat
// environment become explicit server arguments and environment values.

import { env } from 'rt:io'
import { VT_MODES } from '../../src/seat/model.js'

export const SEAT_ENV_KEYS = Object.freeze([
  'DOMINUX_SEAT', 'XDG_SEAT', 'DOMINUX_SEAT_CARDS', 'DOMINUX_SEAT_OUTPUTS', 'DOMINUX_SEAT_INPUTS',
  'DOMINUX_SEAT_AUTH_DIR', 'DOMINUX_DISPLAY', 'DOMINUX_VT', 'XDG_VTNR', 'DOMINUX_VT_MODE',
  'DOMINUX_VT_ACTIVATE', 'DOMINUX_LEASE_FD', 'DOMINUX_LEASE_SOCKET', 'DOMINUX_SEAT_LEASE',
  'DOMINUX_SESSION_ID', 'XAUTHORITY', 'DOMINUX_OWN_SERVER', 'DOMINUX_FAST_SWITCH',
])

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
  if (['1', 'true', 'yes', 'on'].includes(text)) return true
  if (['0', 'false', 'no', 'off'].includes(text)) return false
  return null
}
const flag_on = (value) => value === true || (typeof value === 'string' && bool_of(value) === true)

export const seat_env_values = (read = env) =>
  Object.fromEntries(SEAT_ENV_KEYS.map((key) => [key, read(key)]))

export const seat_hook = (flags = {}, environment = {}) => {
  const read = (key) => text_of(environment?.[key])
  const seat = text_of(flags.seat) ?? read('DOMINUX_SEAT') ?? read('XDG_SEAT')
  const cards = list_of(flags.cards ?? flags.card) ?? list_of(read('DOMINUX_SEAT_CARDS'))
  const outputs = list_of(flags.outputs ?? flags.output) ?? list_of(read('DOMINUX_SEAT_OUTPUTS'))
  const inputs = list_of(flags.inputs ?? flags.input) ?? list_of(read('DOMINUX_SEAT_INPUTS'))
  const vtRaw = flags.vt ?? read('DOMINUX_VT') ?? read('XDG_VTNR')
  const vt = text_of(vtRaw) === 'none' ? null : int_of(vtRaw, 1)
  const vtModeRaw = text_of(flags.vtMode) ?? read('DOMINUX_VT_MODE')
  const vtMode = VT_MODES.includes(vtModeRaw) ? vtModeRaw : null
  const no_auto = flag_on(flags.noAutoActivate)
  const auto = no_auto ? false : bool_of(flags.autoActivate ?? read('DOMINUX_VT_ACTIVATE'))
  const authFile = text_of(flags.auth ?? flags.authFile) ?? read('XAUTHORITY')
  const authDir = text_of(flags.authDir) ?? read('DOMINUX_SEAT_AUTH_DIR')
  const displayFile = text_of(flags.displayFile) ?? read('DOMINUX_DISPLAY')
  const leaseFd = int_of(flags.leaseFd ?? read('DOMINUX_LEASE_FD'), 0)
  const leaseSocket = text_of(flags.leaseSocket) ?? read('DOMINUX_LEASE_SOCKET')
  const leaseRequested = flag_on(flags.lease) || bool_of(read('DOMINUX_SEAT_LEASE')) === true
  const ownServer = flag_on(flags.ownServer) || read('DOMINUX_OWN_SERVER') === '1'
  const fastSwitch = flag_on(flags.park) || flag_on(flags.fastSwitch) || read('DOMINUX_FAST_SWITCH') === '1'
  return {
    seat,
    cards,
    outputs,
    inputs,
    vt,
    vtMode,
    autoActivate: auto,
    authFile,
    authDir,
    displayFile,
    leaseFd,
    leaseSocket,
    leaseRequested,
    ownServer,
    fastSwitch,
    sessionId: read('DOMINUX_SESSION_ID'),
  }
}

export const seat_server_args = (hook = {}) => {
  const args = []
  if (typeof hook.seat === 'string' && hook.seat !== '') args.push('-seat', hook.seat)
  if (Array.isArray(hook.cards) && hook.cards.length > 0) args.push('-cards', hook.cards.join(','))
  if (Array.isArray(hook.outputs) && hook.outputs.length > 0) args.push('-outputs', hook.outputs.join(','))
  if (Array.isArray(hook.inputs) && hook.inputs.length > 0) args.push('-input', hook.inputs.join(','))
  if (Number.isInteger(hook.vt) && hook.vt >= 1) args.push('-vt', String(hook.vt))
  if (typeof hook.vtMode === 'string' && hook.vtMode !== '') args.push('-vt-mode', hook.vtMode)
  if (hook.autoActivate === false) args.push('-no-auto-activate')
  if (typeof hook.authFile === 'string' && hook.authFile !== '') args.push('-auth', hook.authFile)
  if (typeof hook.authDir === 'string' && hook.authDir !== '') args.push('-auth-dir', hook.authDir)
  if (typeof hook.displayFile === 'string' && hook.displayFile !== '') args.push('-display-file', hook.displayFile)
  if (Number.isInteger(hook.leaseFd) && hook.leaseFd >= 0) args.push('-lease-fd', String(hook.leaseFd))
  if (typeof hook.leaseSocket === 'string' && hook.leaseSocket !== '') args.push('-lease-socket', hook.leaseSocket)
  if (hook.leaseRequested === true) args.push('-lease')
  return args
}

export const seat_server_env = (hook = {}) => {
  const env = {}
  if (typeof hook.seat === 'string' && hook.seat !== '') {
    env.DOMINUX_SEAT = hook.seat
    env.XDG_SEAT = hook.seat
  }
  if (Array.isArray(hook.cards) && hook.cards.length > 0) env.DOMINUX_SEAT_CARDS = hook.cards.join(',')
  if (Array.isArray(hook.outputs) && hook.outputs.length > 0) env.DOMINUX_SEAT_OUTPUTS = hook.outputs.join(',')
  if (Array.isArray(hook.inputs) && hook.inputs.length > 0) env.DOMINUX_SEAT_INPUTS = hook.inputs.join(',')
  if (Number.isInteger(hook.vt) && hook.vt >= 1) {
    env.XDG_VTNR = String(hook.vt)
    env.DOMINUX_VT = String(hook.vt)
  }
  if (typeof hook.vtMode === 'string' && hook.vtMode !== '') env.DOMINUX_VT_MODE = hook.vtMode
  if (hook.autoActivate === false) env.DOMINUX_VT_ACTIVATE = '0'
  if (typeof hook.authDir === 'string' && hook.authDir !== '') env.DOMINUX_SEAT_AUTH_DIR = hook.authDir
  if (typeof hook.displayFile === 'string' && hook.displayFile !== '') env.DOMINUX_DISPLAY = hook.displayFile
  if (Number.isInteger(hook.leaseFd) && hook.leaseFd >= 0) env.DOMINUX_LEASE_FD = String(hook.leaseFd)
  if (typeof hook.leaseSocket === 'string' && hook.leaseSocket !== '') env.DOMINUX_LEASE_SOCKET = hook.leaseSocket
  if (hook.leaseRequested === true) env.DOMINUX_SEAT_LEASE = '1'
  if (typeof hook.authFile === 'string' && hook.authFile !== '') env.XAUTHORITY = hook.authFile
  if (typeof hook.sessionId === 'string' && hook.sessionId !== '') env.DOMINUX_SESSION_ID = hook.sessionId
  return env
}
