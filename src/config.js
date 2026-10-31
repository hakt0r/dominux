// config — flags job: Xorg-style options, one JSON file, no environment magic.

const DEFAULTS = Object.freeze({
  display: 0,
  card: '/dev/dri/card0',
  renderNode: '/dev/dri/renderD128',
  seat: 'seat0',
  authFile: '/root/.Xauthority',
  noauth: false,
  nolisten: false,
  allowHeadless: false,
  scanout: null,
  nested: false,
  width: null,
  height: null,
  refresh: null,
  output: null,
  logLevel: 'info',
  logFile: null,
  displayfd: null,
  config: null,
  verbose: false,
})

const VALUE_FLAGS = new Map([
  ['-auth', 'authFile'],
  ['-seat', 'seat'],
  ['-displayfd', 'displayfd'],
  ['-logfile', 'logFile'],
  ['-logverbose', 'logLevel'],
  ['-config', 'config'],
  ['-output', 'output'],
  ['-card', 'card'],
  ['-refresh', 'refresh'],
  ['-render-node', 'renderNode'],
  ['-scanout', 'scanout'],
])

const BOOL_FLAGS = new Map([
  ['-noauth', ['noauth', true]],
  ['-nolisten', ['nolisten', true]],
  ['+noauth', ['noauth', false]],
  ['-headless', ['allowHeadless', true]],
  ['-nested', ['nested', true]],
  ['-verbose', ['verbose', true]],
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

const consume_pairs = (argv) => {
  const options = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const token = String(argv[i])
    if (token === '--' || token === '-listen') continue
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
  return { options, rest }
}

/**
 * Merge the JSON config, the defaults and the command line, in that order.
 * Parsing is pure; reading the file is the caller's job.
 */
export const merge_config = (fileConfig, argv) => {
  const { options, rest } = consume_pairs(argv)
  const merged = { ...DEFAULTS, ...(fileConfig ?? {}), ...options }
  if (merged.displayfd !== null) merged.displayfd = parse_number(merged.displayfd, '-displayfd')
  if (merged.width !== null) merged.width = parse_number(merged.width, 'width')
  if (merged.height !== null) merged.height = parse_number(merged.height, 'height')
  if (merged.refresh !== null) merged.refresh = parse_number(merged.refresh, '-refresh')
  if (rest.length > 0) merged.extraArgs = rest
  return merged
}

export const config_path = (argv) => {
  const { options } = consume_pairs(argv)
  return options.config ?? null
}

export const defaults = () => ({ ...DEFAULTS })
