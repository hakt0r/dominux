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
const VALUE_FLAGS = new Map(
  Object.entries({
    '-auth': 'authFile',
    '-seat': 'seat',
    '-displayfd': 'displayfd',
    '-logfile': 'logFile',
    '-logverbose': 'logLevel',
    '-config': 'config',
    '-output': 'output',
    '-outputs': 'outputs',
    '-mode': 'mode',
    '-card': 'card',
    '-cards': 'cards',
    '-vt': 'vt',
    '-vt-mode': 'vtMode',
    '-lease-fd': 'leaseFd',
    '-lease-socket': 'leaseSocket',
    '-display-file': 'displayFile',
    '-auth-dir': 'authDir',
    '-refresh': 'refresh',
    '-render-node': 'renderNode',
    '-scanout': 'scanout',
    '-port': 'tcpPort',
    '-listen-host': 'listenHost',
    '-bind-host': 'listenHost',
    '-tcp-host': 'listenHost',
    '-input': 'input',
    '-inputs': 'inputs',
    '-xkb-rules': 'xkbRules',
    '-xkb-model': 'xkbModel',
    '-xkb-layout': 'xkbLayout',
    '-xkb-variant': 'xkbVariant',
    '-xkb-options': 'xkbOptions',
  }),
)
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
const TRANSPORTS = new Set(['unix', 'tcp'])
const XKB_FIELDS = [['xkbRules', 'rules'], ['xkbModel', 'model'], ['xkbLayout', 'layout'], ['xkbVariant', 'variant'], [
  'xkbOptions',
  'options',
]]
const XKB_ENV = {
  rules: 'XKB_DEFAULT_RULES',
  model: 'XKB_DEFAULT_MODEL',
  layout: 'XKB_DEFAULT_LAYOUT',
  variant: 'XKB_DEFAULT_VARIANT',
  options: 'XKB_DEFAULT_OPTIONS',
}
const XKB_DEFAULTS = { rules: 'evdev', model: 'pc105', layout: 'us', variant: '', options: '' }
const the_bool = (value, fallback) => {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'boolean') return value
  const text = String(value).trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(text)) return true
  if (['0', 'false', 'no', 'off'].includes(text)) return false
  return fallback
}
const parse_number = (text, name) => {
  const value = Number(text)
  if (!Number.isInteger(value) || value < 0) throw new Error(`dominux: bad value for ${name}: ${text}`)
  return value
}
const parse_display = (token) => {
  const match = /^:(\d+)(?:\.\d+)?$/.exec(token)
  return match === null ? null : Number(match[1])
}
const split_list = (value) =>
  (Array.isArray(value) ? value : String(value).split(',')).map((entry) => String(entry).trim()).filter(Boolean)
const expand_transports = (value) =>
  split_list(value)
    .flatMap((token) => {
      if (token !== 'all' && !TRANSPORTS.has(token)) throw new Error(`dominux: unknown listen transport: ${token}`)
      return token === 'all' ? ['unix', 'tcp'] : [token]
    })
const is_transport = (value) =>
  value !== undefined && split_list(value).every((token) => token === 'all' || TRANSPORTS.has(token))
const consume_pairs = (argv) => {
  const options = {}, listen = [], rest = []
  for (let i = 0; i < argv.length; i++) {
    const token = String(argv[i])
    if (token === '--') continue
    if (token === '-listen' || token === '-nolisten') {
      const next = argv[i + 1]
      if (token === '-listen') {
        if (next === undefined) throw new Error('dominux: -listen needs a transport')
        listen.push({ add: expand_transports(next) })
        i += 1
      } else if (is_transport(next)) {
        listen.push({ remove: expand_transports(next) })
        i += 1
      } else listen.push({ clear: true })
      continue
    }
    const bool = BOOL_FLAGS.get(token)
    if (bool !== undefined) {
      options[bool[0]] = bool[1]
      continue
    }
    const key = VALUE_FLAGS.get(token)
    if (key !== undefined) {
      if (argv[i + 1] === undefined) throw new Error(`dominux: ${token} needs a value`)
      options[key] = String(argv[i + 1])
      i += 1
      continue
    }
    const display = parse_display(token)
    if (display !== null) options.display = display
    else if (!token.startsWith('-')) rest.push(token)
  }
  if (listen.length > 0) options.listenOps = listen
  return { options, rest }
}
const base_listen = (value) => {
  if (value === undefined || value === null) return ['unix']
  return [...new Set((Array.isArray(value) ? value : [value]).flatMap(expand_transports))]
}
const apply_listen_ops = (base, ops = []) =>
  ops.reduce((current, op) => {
    if (op.clear === true) return []
    const added = op.add === undefined ? current : [...new Set([...current, ...op.add])]
    return op.remove === undefined ? added : added.filter((transport) => !op.remove.includes(transport))
  }, [...base])
const input_filter = (value) => (value === undefined || value === null ? null : split_list(value))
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
const text_or_null = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
export const seat_env_hints = (environment = {}) => {
  const read = (key) => {
    const value = environment?.[key]
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
  }
  const lease = read('DOMINUX_LEASE_FD'),
    lease_number = lease === null ? null : Number(lease),
    activate = read('DOMINUX_VT_ACTIVATE')
  return {
    seat: read('DOMINUX_SEAT') ?? read('XDG_SEAT'),
    cards: list_or_null(read('DOMINUX_SEAT_CARDS')),
    outputs: list_or_null(read('DOMINUX_SEAT_OUTPUTS')),
    inputs: list_or_null(read('DOMINUX_SEAT_INPUTS')),
    vt: read('DOMINUX_VT') ?? read('XDG_VTNR'),
    vtMode: read('DOMINUX_VT_MODE'),
    autoActivate: activate === null ? null : the_bool(activate, true),
    displayFile: read('DOMINUX_DISPLAY'),
    authDir: read('DOMINUX_SEAT_AUTH_DIR'),
    leaseFd: lease_number !== null && Number.isInteger(lease_number) && lease_number >= 0 ? lease_number : null,
    leaseSocket: read('DOMINUX_LEASE_SOCKET'),
    leaseRequested: ['1', 'true', 'yes'].includes((read('DOMINUX_SEAT_LEASE') ?? '').toLowerCase()),
  }
}
const apply_seat_hints = (merged, fileConfig, flags, environment) => {
  const hints = seat_env_hints(environment),
    chosen = (key) => flags[key] !== undefined || fileConfig?.[key] !== undefined
  for (const key of ['seat', 'cards', 'outputs', 'vt', 'vtMode', 'displayFile', 'authDir']) {
    if (!chosen(key) && hints[key] !== null) merged[key] = hints[key]
  }
  if (!chosen('input') && !chosen('inputs') && hints.inputs !== null) merged.input = hints.inputs
  if (!chosen('autoActivate') && hints.autoActivate !== null) merged.autoActivate = hints.autoActivate
  if (!chosen('leaseFd') && hints.leaseFd !== null) merged.leaseFd = hints.leaseFd
  if (!chosen('leaseSocket') && hints.leaseSocket !== null) merged.leaseSocket = hints.leaseSocket
  if (!chosen('leaseRequested') && hints.leaseRequested === true) merged.leaseRequested = true
  return merged
}
const merge_xkb = (merged, fileConfig, flags) => {
  for (const [field, key] of XKB_FIELDS) {
    if (flags[field] !== undefined) merged[field] = flags[field]
    else {merged[field] = fileConfig?.[field] !== undefined && fileConfig[field] !== null
        ? fileConfig[field]
        : fileConfig?.xkb?.[key] ?? null}
  }
  merged.xkb = {
    rules: merged.xkbRules,
    model: merged.xkbModel,
    layout: merged.xkbLayout,
    variant: merged.xkbVariant,
    options: merged.xkbOptions,
  }
}
const KEYBOARD_NAMES = {
  XKBRULES: 'rules',
  XKBMODEL: 'model',
  XKBLAYOUT: 'layout',
  XKBVARIANT: 'variant',
  XKBOPTIONS: 'options',
}
export const parse_default_keyboard = (text) => {
  const out = {}
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const cut = line.indexOf('=')
    if (cut <= 0) continue
    const key = KEYBOARD_NAMES[line.slice(0, cut).trim()]
    if (key === undefined) continue
    let value = line.slice(cut + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}
export const resolve_xkb = (config = {}, env = {}, keyboardText = '') => {
  const keyboard = parse_default_keyboard(keyboardText),
    field_of = Object.fromEntries(XKB_FIELDS.map(([field, key]) => [key, field]))
  const pick = (key) => {
    const candidates = [config.xkb?.[key] ?? config[field_of[key]], env[XKB_ENV[key]], keyboard[key]]
    const found = candidates.find((value) => value !== undefined && value !== null && value !== '')
    return found === undefined ? XKB_DEFAULTS[key] : String(found)
  }
  return Object.fromEntries(Object.keys(XKB_DEFAULTS).map((key) => [key, pick(key)]))
}
export const merge_config = (fileConfig, argv, environment = {}) => {
  const { options, rest } = consume_pairs(argv)
  const { listenOps, ...flags } = options
  const source = fileConfig ?? {}, merged = { ...DEFAULTS, ...source, ...flags }
  merge_xkb(merged, source, flags)
  apply_seat_hints(merged, source, flags, environment)
  merged.listen = apply_listen_ops(base_listen(source.listen ?? DEFAULTS.listen), listenOps)
  if (flags.input === undefined && flags.inputs !== undefined) merged.input = flags.inputs
  else if (source.input === undefined && source.inputs !== undefined && flags.inputs === undefined) {
    merged.input = source.inputs
  }
  merged.input = input_filter(merged.input)
  merged.cards = list_or_null(merged.cards)
  merged.outputs = list_or_null(merged.outputs)
  merged.vt = optional_int(merged.vt, 1, '-vt')
  merged.vtMode = vt_mode_of(merged.vtMode)
  merged.autoActivate = the_bool(merged.autoActivate, true)
  merged.leaseFd = optional_int(merged.leaseFd, 0, '-lease-fd')
  merged.leaseRequested = the_bool(merged.leaseRequested, false)
  for (const key of ['displayFile', 'authDir', 'leaseSocket', 'listenHost']) merged[key] = text_or_null(merged[key])
  for (
    const [key, name] of [['displayfd', '-displayfd'], ['width', 'width'], ['height', 'height'], [
      'refresh',
      '-refresh',
    ], ['tcpPort', '-port']]
  ) {
    if (merged[key] !== null) merged[key] = parse_number(merged[key], name)
  }
  if (merged.listenHost !== null) {
    const checked = validate_bind_host(merged.listenHost)
    if (!checked.ok) throw new Error(`dominux: bad value for -listen-host: ${merged.listenHost}`)
    merged.listenHost = checked.host
  }
  if (rest.length > 0) merged.extraArgs = rest
  return merged
}
export const config_path = (argv) => consume_pairs(argv).options.config ?? null
export const defaults = () => ({ ...DEFAULTS })
