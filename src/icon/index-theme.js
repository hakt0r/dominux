const DEFAULT_SCALE = 1
const DEFAULT_SIZE = 16
const DEFAULT_THRESHOLD = 2
const DEFAULT_TYPE = 'Threshold'
const TYPES = Object.freeze(['Fixed', 'Scalable', 'Threshold'])
const TYPE_RANK = Object.freeze({ Fixed: 0, Scalable: 1, Threshold: 2 })
const DIR_SHAPE = /^(\d+)(?:x(\d+))?(?:@(\d+)x?)?\//i
const LIST_SPLIT = /[,\s]+/

const text = (value) => String(value ?? '').trim()
const number_or = (value, fallback) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}
const positive_or = (value, fallback) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export const parse_ini = (input) => {
  const sections = {}
  let current = null
  for (const raw of String(input ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue
    const header = /^\[([^\]]+)\]$/.exec(line)
    if (header !== null) {
      current = header[1].trim()
      if (sections[current] === undefined) sections[current] = {}
      continue
    }
    if (current === null) continue
    const at = line.indexOf('=')
    if (at <= 0) continue
    sections[current][line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return sections
}

const pick = (section, name) => {
  if (section === null || section === undefined) return undefined
  if (section[name] !== undefined) return section[name]
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(section)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

const csv = (value) => {
  if (Array.isArray(value)) return value.map(text).filter((entry) => entry !== '')
  return String(value ?? '').split(LIST_SPLIT).map((entry) => entry.trim()).filter((entry) => entry !== '')
}

const directory_shape = (name) => {
  const match = DIR_SHAPE.exec(`${name}/`)
  if (match === null) return { size: DEFAULT_SIZE, scale: DEFAULT_SCALE }
  return {
    size: positive_or(match[1], DEFAULT_SIZE),
    scale: positive_or(match[3], DEFAULT_SCALE),
  }
}

const normalize_type = (value) => {
  const raw = text(value)
  const found = TYPES.find((entry) => entry.toLowerCase() === raw.toLowerCase())
  return found ?? DEFAULT_TYPE
}

const directory_of = (name, section) => {
  const shape = directory_shape(name)
  const size = positive_or(pick(section, 'Size'), shape.size)
  const scale = positive_or(pick(section, 'Scale'), shape.scale)
  const min_size = positive_or(pick(section, 'MinSize'), size)
  const max_size = positive_or(pick(section, 'MaxSize'), size)
  return Object.freeze({
    name,
    size,
    scale,
    type: normalize_type(pick(section, 'Type')),
    min_size,
    max_size,
    threshold: Math.max(0, number_or(pick(section, 'Threshold'), DEFAULT_THRESHOLD)),
  })
}

const directory_names = (meta) => {
  const names = [...csv(pick(meta, 'Directories')), ...csv(pick(meta, 'ScaledDirectories'))]
  return [...new Set(names)]
}

export const parse_index_theme = (input) => {
  const ini = parse_ini(input)
  const meta = ini['Icon Theme'] ?? {}
  return Object.freeze({
    name: text(pick(meta, 'Name')),
    inherits: Object.freeze(csv(pick(meta, 'Inherits'))),
    hidden: text(pick(meta, 'Hidden')).toLowerCase() === 'true',
    directories: Object.freeze(directory_names(meta).map((name) => directory_of(name, ini[name] ?? {}))),
  })
}

const range_distance = (desired, low, high) => {
  if (desired < low) return low - desired
  if (desired > high) return desired - high
  return 0
}

export const directory_distance = (directory, { target = 22 } = {}) => {
  const desired = Math.max(1, number_or(target, 22))
  if (directory.type === 'Scalable') {
    const low = directory.min_size * directory.scale
    const high = directory.max_size * directory.scale
    return range_distance(desired, low, high)
  }
  const physical = directory.size * directory.scale
  if (directory.type === 'Threshold') {
    const slack = directory.threshold * directory.scale
    return range_distance(desired, physical - slack, physical + slack)
  }
  return Math.abs(physical - desired)
}

export const directory_score = (directory, { target = 22, scale = 1 } = {}) => {
  const desired_scale = Math.max(0.1, number_or(scale, 1))
  const distance = directory_distance(directory, { target })
  const scale_distance = Math.abs(directory.scale - desired_scale)
  const type_rank = TYPE_RANK[directory.type] ?? TYPE_RANK.Threshold
  return distance * 1000 + scale_distance * 100 + type_rank
}

export const sort_directories = (directories, options = {}) =>
  [...directories]
    .map((directory) => ({ directory, score: directory_score(directory, options) }))
    .sort((left, right) =>
      left.score - right.score ||
      (TYPE_RANK[left.directory.type] ?? 9) - (TYPE_RANK[right.directory.type] ?? 9) ||
      right.directory.size - left.directory.size ||
      left.directory.name.localeCompare(right.directory.name))
    .map((entry) => entry.directory)
