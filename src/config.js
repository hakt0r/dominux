// config — flags job: Xorg-style options, one JSON file, no environment magic.

const DEFAULTS = Object.freeze({
  display: 0,
  card: '/dev/dri/card0',
  renderNode: '/dev/dri/renderD128',
  seat: 'seat0',
  authFile: '/root/.Xauthority',
  noauth: false,
  listen: ['unix'],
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
  ['-mode', 'mode'],
  ['-card', 'card'],
  ['-refresh', 'refresh'],
  ['-render-node', 'renderNode'],
  ['-scanout', 'scanout'],
  ['-port', 'tcpPort'],
  ['-input', 'input'],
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

export const merge_config = (fileConfig, argv) => {
  const { options, rest } = consume_pairs(argv)
  const { listenOps, ...flags } = options
  const merged = { ...DEFAULTS, ...(fileConfig ?? {}), ...flags }
  merge_xkb(merged, fileConfig, flags)
  merged.listen = apply_listen_ops(base_listen((fileConfig ?? {}).listen ?? DEFAULTS.listen), listenOps)
  merged.input = input_filter(merged.input)
  if (merged.displayfd !== null) merged.displayfd = parse_number(merged.displayfd, '-displayfd')
  if (merged.width !== null) merged.width = parse_number(merged.width, 'width')
  if (merged.height !== null) merged.height = parse_number(merged.height, 'height')
  if (merged.refresh !== null) merged.refresh = parse_number(merged.refresh, '-refresh')
  if (merged.tcpPort !== null) merged.tcpPort = parse_number(merged.tcpPort, '-port')
  if (rest.length > 0) merged.extraArgs = rest
  return merged
}

export const config_path = (argv) => {
  const { options } = consume_pairs(argv)
  return options.config ?? null
}

export const defaults = () => ({ ...DEFAULTS })
