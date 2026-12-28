// config — flags job: Xorg-style options, one JSON file, no environment magic.

import { VT_MODES } from './seat/model.js'
import { validate_bind_host } from './mesh/bind.js'

const DEFAULTS = Object.freeze({
  display: 0,
  card: null,
  cards: null,
  renderNode: '/dev/dri/renderD128',
  seat: 'seat0',
  authFile: '/root/.Xauthority',
  authDir: null,
  displayFile: null,
  vt: null,
  vtMode: 'handover',
  autoActivate: true,
  leaseFd: null,
  leaseSocket: null,
  leaseRequested: false,
  noauth: false,
  listen: ['unix'],
  listenHost: null,
  tcpPort: null,
  input: null,
  allowHeadless: false,
  scanout: null,
  nested: false,
  magnify: false,
  width: null,
  height: null,
  refresh: null,
  output: null,
  outputs: null,
  mode: null,
  logLevel: 'info',
  logFile: null,
  displayfd: null,
  config: null,
  splash: true,
  verbose: false,
  xkbRules: null,
  xkbModel: null,
  xkbLayout: null,
  xkbVariant: null,
  xkbOptions: null,
})

const VALUE_FLAGS = new Map([
  ['-auth', 'authFile'],
  ['-seat', 'seat'],
  ['-displayfd', 'displayfd'],
  ['-logfile', 'logFile'],
  ['-logverbose', 'logLevel'],
  ['-config', 'config'],
  ['-output', 'output'],
  ['-outputs', 'outputs'],
  ['-mode', 'mode'],
  ['-card', 'card'],
  ['-cards', 'cards'],
  ['-vt', 'vt'],
  ['-vt-mode', 'vtMode'],
  ['-lease-fd', 'leaseFd'],
  ['-lease-socket', 'leaseSocket'],
  ['-display-file', 'displayFile'],
  ['-auth-dir', 'authDir'],
  ['-refresh', 'refresh'],
  ['-render-node', 'renderNode'],
  ['-scanout', 'scanout'],
  ['-port', 'tcpPort'],
  ['-listen-host', 'listenHost'],
  ['-bind-host', 'listenHost'],
  ['-tcp-host', 'listenHost'],
  ['-input', 'input'],
  ['-inputs', 'inputs'],
  ['-xkb-rules', 'xkbRules'],
  ['-xkb-model', 'xkbModel'],
  ['-xkb-layout', 'xkbLayout'],
  ['-xkb-variant', 'xkbVariant'],
  ['-xkb-options', 'xkbOptions'],
])

const BOOL_FLAGS = new Map([
  ['-noauth', ['noauth', true]],
  ['+noauth', ['noauth', false]],
  ['-headless', ['allowHeadless', true]],
  ['-nested', ['nested', true]],
  ['-magnify', ['magnify', true]],
  ['+magnify', ['magnify', false]],
  ['-verbose', ['verbose', true]],
  ['-nosplash', ['splash', false]],
  ['+splash', ['splash', true]],
  ['-no-auto-activate', ['autoActivate', false]],
  ['-auto-activate', ['autoActivate', true]],
  ['-lease', ['leaseRequested', true]],
  ['-version', ['version', true]],
  ['-help', ['help', true]],
])

const parse_number = (text, name) => {
  const value = Number(text)
  if (!Number.isInteger(value) || value < 0) throw new Error(`dominux: bad value for ${name}: ${text}`)
  return value
}

const parse_display = (token) => {
  const match = /^:(\d+)(?:\.\d+)?$/.exec(token)
  if (match === null) return null
  return Number(match[1])
}

const TRANSPORTS = new Set(['unix', 'tcp'])

const transport_tokens = (value) => {
  const tokens = String(value).split(',').map((token) => token.trim()).filter(Boolean)
  for (const token of tokens) {
    if (token !== 'all' && !TRANSPORTS.has(token)) throw new Error(`dominux: unknown listen transport: ${token}`)
  }
  return tokens.flatMap((token) => (token === 'all' ? ['unix', 'tcp'] : [token]))
}

const is_transport = (value) => {
  if (value === undefined) return false
  const tokens = String(value).split(',').map((token) => token.trim()).filter(Boolean)
  return tokens.length > 0 && tokens.every((token) => token === 'all' || TRANSPORTS.has(token))
}

const consume_pairs = (argv) => {
  const options = {}
  const listen = []
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const token = String(argv[i])
    if (token === '--') continue
    if (token === '-listen') {
      const value = argv[i + 1]
      if (value === undefined) throw new Error('dominux: -listen needs a transport')
      listen.push({ add: transport_tokens(value) })
      i += 1
      continue
    }
    if (token === '-nolisten') {
      const value = argv[i + 1]
      if (is_transport(value)) {
        listen.push({ remove: transport_tokens(value) })
        i += 1
      } else {
        listen.push({ clear: true })
      }
      continue
    }
    const bool = BOOL_FLAGS.get(token)
    if (bool !== undefined) {
      options[bool[0]] = bool[1]
      continue
    }
    const key = VALUE_FLAGS.get(token)
    if (key !== undefined) {
      const value = argv[i + 1]
      if (value === undefined) throw new Error(`dominux: ${token} needs a value`)
      options[key] = String(value)
      i += 1
      continue
    }
    const display = parse_display(token)
    if (display !== null) {
      options.display = display
      continue
    }
    if (token.startsWith('-')) continue
    rest.push(token)
  }
  if (listen.length > 0) options.listenOps = listen
  return { options, rest }
}

const base_listen = (value) => {
  if (value === undefined || value === null) return ['unix']
  const tokens = Array.isArray(value) ? value.flatMap((entry) => String(entry).split(',')) : String(value).split(',')
  const out = tokens
    .map((token) => token.trim())
    .filter(Boolean)
    .flatMap((token) => (token === 'all' ? ['unix', 'tcp'] : [token]))
  for (const token of out) if (!TRANSPORTS.has(token)) throw new Error(`dominux: unknown listen transport: ${token}`)
  return [...new Set(out)]
}

const apply_listen_ops = (base, ops = []) => {
  let current = [...base]
  for (const op of ops) {
    if (op.clear === true) current = []
    if (op.add !== undefined) current = [...new Set([...current, ...op.add])]
    if (op.remove !== undefined) current = current.filter((transport) => !op.remove.includes(transport))
  }
  return current
}

const input_filter = (value) => {
  if (value === undefined || value === null) return null
  const entries = Array.isArray(value) ? value : String(value).split(',')
  return entries.map((entry) => String(entry).trim()).filter(Boolean)
}

const list_or_null = (value) => {
  const list = input_filter(value)
  return list === null || list.length === 0 ? null : list
}

const optional_int = (value, minimum, name) => {
  if (value === undefined || value === null || value === '') return null
  const number = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isInteger(number) || number < minimum) throw new Error(`dominux: bad value for ${name}: ${value}`)
  return number
}

const vt_mode_of = (value) => {
  if (value === undefined || value === null || value === '') return 'handover'
  const mode = String(value).trim()
  if (!VT_MODES.includes(mode)) throw new Error(`dominux: unknown vt mode: ${mode}`)
  return mode
}

const bool_of = (value, fallback) => {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'boolean') return value
  const text = String(value).trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(text)) return true
  if (['0', 'false', 'no', 'off'].includes(text)) return false
  return fallback
}

const text_or_null = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

export const seat_env_hints = (environment = {}) => {
  const read = (key) => {
    const value = environment?.[key]
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
  }
  const auto = read('DOMINUX_VT_ACTIVATE')
  const lease = read('DOMINUX_LEASE_FD')
  let leaseFd = null
  if (lease !== null) {
    const number = Number(lease)
    leaseFd = Number.isInteger(number) && number >= 0 ? number : null
  }
  return {
    seat: read('DOMINUX_SEAT') ?? read('XDG_SEAT'),
    cards: list_or_null(read('DOMINUX_SEAT_CARDS')),
    outputs: list_or_null(read('DOMINUX_SEAT_OUTPUTS')),
    inputs: list_or_null(read('DOMINUX_SEAT_INPUTS')),
    vt: read('DOMINUX_VT') ?? read('XDG_VTNR'),
    vtMode: read('DOMINUX_VT_MODE'),
    autoActivate: auto === null ? null : bool_of(auto, true),
    displayFile: read('DOMINUX_DISPLAY'),
    authDir: read('DOMINUX_SEAT_AUTH_DIR'),
    leaseFd,
    leaseSocket: read('DOMINUX_LEASE_SOCKET'),
    leaseRequested: ['1', 'true', 'yes'].includes((read('DOMINUX_SEAT_LEASE') ?? '').toLowerCase()),
  }
}

const apply_seat_hints = (merged, fileConfig, flags, environment) => {
  const hints = seat_env_hints(environment)
  const chosen = (key) => flags[key] !== undefined || fileConfig?.[key] !== undefined
  if (!chosen('seat') && hints.seat !== null) merged.seat = hints.seat
  if (!chosen('cards') && hints.cards !== null) merged.cards = hints.cards
  if (!chosen('outputs') && hints.outputs !== null) merged.outputs = hints.outputs
  if (!chosen('input') && !chosen('inputs') && hints.inputs !== null) merged.input = hints.inputs
  if (!chosen('vt') && hints.vt !== null) merged.vt = hints.vt
  if (!chosen('vtMode') && hints.vtMode !== null) merged.vtMode = hints.vtMode
  if (!chosen('autoActivate') && hints.autoActivate !== null) merged.autoActivate = hints.autoActivate
  if (!chosen('displayFile') && hints.displayFile !== null) merged.displayFile = hints.displayFile
  if (!chosen('authDir') && hints.authDir !== null) merged.authDir = hints.authDir
  if (!chosen('leaseFd') && hints.leaseFd !== null) merged.leaseFd = hints.leaseFd
  if (!chosen('leaseSocket') && hints.leaseSocket !== null) merged.leaseSocket = hints.leaseSocket
  if (!chosen('leaseRequested') && hints.leaseRequested === true) merged.leaseRequested = true
  return merged
}

/**
 * Merge the JSON config, the defaults and the command line, in that order.
 * Parsing is pure; reading the file is the caller's job.
 */
const XKB_FIELDS = [
  ['xkbRules', 'rules'], ['xkbModel', 'model'], ['xkbLayout', 'layout'],
  ['xkbVariant', 'variant'], ['xkbOptions', 'options'],
]

const merge_xkb = (merged, fileConfig, flags) => {
  for (const [field, key] of XKB_FIELDS) {
    if (flags[field] !== undefined) merged[field] = flags[field]
    else if (fileConfig?.[field] !== undefined && fileConfig[field] !== null) merged[field] = fileConfig[field]
    else merged[field] = fileConfig?.xkb?.[key] ?? null
  }
  merged.xkb = {
    rules: merged.xkbRules,
    model: merged.xkbModel,
    layout: merged.xkbLayout,
    variant: merged.xkbVariant,
    options: merged.xkbOptions,
  }
}

export const parse_default_keyboard = (text) => {
  const names = Object.freeze({
    XKBRULES: 'rules', XKBMODEL: 'model', XKBLAYOUT: 'layout', XKBVARIANT: 'variant', XKBOPTIONS: 'options',
  })
  const out = {}
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const cut = line.indexOf('=')
    if (cut <= 0) continue
    const key = names[line.slice(0, cut).trim()]
    if (key === undefined) continue
    let value = line.slice(cut + 1).trim()
    if ((value.startsWith('\"') && value.endsWith('\"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

export const resolve_xkb = (config = {}, env = {}, keyboardText = '') => {
  const keyboard = parse_default_keyboard(keyboardText)
  const envNames = {
    rules: 'XKB_DEFAULT_RULES', model: 'XKB_DEFAULT_MODEL', layout: 'XKB_DEFAULT_LAYOUT',
    variant: 'XKB_DEFAULT_VARIANT', options: 'XKB_DEFAULT_OPTIONS',
  }
  const fields = { rules: 'xkbRules', model: 'xkbModel', layout: 'xkbLayout', variant: 'xkbVariant', options: 'xkbOptions' }
  const defaults = { rules: 'evdev', model: 'pc105', layout: 'us', variant: '', options: '' }
  const pick = (key) => {
    const fromConfig = config.xkb?.[key] ?? config[fields[key]]
    if (fromConfig !== undefined && fromConfig !== null) return String(fromConfig)
    const fromEnv = env[envNames[key]]
    if (fromEnv !== undefined && fromEnv !== null && fromEnv !== '') return String(fromEnv)
    const fromKeyboard = keyboard[key]
    if (fromKeyboard !== undefined) return String(fromKeyboard)
    return defaults[key]
  }
  return {
    rules: pick('rules'), model: pick('model'), layout: pick('layout'),
    variant: pick('variant'), options: pick('options'),
  }
}

export const merge_config = (fileConfig, argv, environment = {}) => {
  const { options, rest } = consume_pairs(argv)
  const { listenOps, ...flags } = options
  const source = fileConfig ?? {}
  const merged = { ...DEFAULTS, ...source, ...flags }
  merge_xkb(merged, source, flags)
  apply_seat_hints(merged, source, flags, environment)
  merged.listen = apply_listen_ops(base_listen(source.listen ?? DEFAULTS.listen), listenOps)
  if (flags.input === undefined && flags.inputs !== undefined) merged.input = flags.inputs
  else if (source.input === undefined && source.inputs !== undefined && flags.inputs === undefined) merged.input = source.inputs
  merged.input = input_filter(merged.input)
  merged.cards = list_or_null(merged.cards)
  merged.outputs = list_or_null(merged.outputs)
  merged.vt = optional_int(merged.vt, 1, '-vt')
  merged.vtMode = vt_mode_of(merged.vtMode)
  merged.autoActivate = bool_of(merged.autoActivate, true)
  merged.leaseFd = optional_int(merged.leaseFd, 0, '-lease-fd')
  merged.leaseRequested = bool_of(merged.leaseRequested, false)
  merged.displayFile = text_or_null(merged.displayFile)
  merged.authDir = text_or_null(merged.authDir)
  merged.leaseSocket = text_or_null(merged.leaseSocket)
  if (merged.displayfd !== null) merged.displayfd = parse_number(merged.displayfd, '-displayfd')
  if (merged.width !== null) merged.width = parse_number(merged.width, 'width')
  if (merged.height !== null) merged.height = parse_number(merged.height, 'height')
  if (merged.refresh !== null) merged.refresh = parse_number(merged.refresh, '-refresh')
  if (merged.tcpPort !== null) merged.tcpPort = parse_number(merged.tcpPort, '-port')
  merged.listenHost = text_or_null(merged.listenHost)
  if (merged.listenHost !== null) {
    const checked = validate_bind_host(merged.listenHost)
    if (!checked.ok) throw new Error(`dominux: bad value for -listen-host: ${merged.listenHost}`)
    merged.listenHost = checked.host
  }
  if (rest.length > 0) merged.extraArgs = rest
  return merged
}

export const config_path = (argv) => {
  const { options } = consume_pairs(argv)
  return options.config ?? null
}

export const defaults = () => ({ ...DEFAULTS })
