const D_SCALE = 1
const D_SIZE = 16
const D_THRESHOLD = 2
const D_TYPE = 'Threshold'
const TYPES = Object.freeze(['Fixed', 'Scalable', 'Threshold'])
const TYPE_RANK = { Fixed: 0, Scalable: 1, Threshold: 2 }
const DIR_SHAPE = /^(\d+)(?:x(\d+))?(?:@(\d+)x?)?\//i
const LIST_SPLIT = /[,\s]+/
const text = (v) => String(v ?? '').trim()
const number_or = (v, f) => Number.isFinite(Number(v)) ? Number(v) : f
const positive_or = (v, f) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : f
const parse_ini = (input) => {
  const sections = {}
  let current = null
  for (const raw of String(input ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue
    const header = /^\[([^\]]+)\]$/.exec(line)
    if (header !== null) {
      current = header[1].trim()
      sections[current] ??= {}
      continue
    }
    if (current === null) continue
    const at = line.indexOf('=')
    if (at > 0) sections[current][line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return sections
}
const pick = (section, name) => {
  if (section === null || section === undefined) return undefined
  if (section[name] !== undefined) return section[name]
  const lower = name.toLowerCase()
  return Object.entries(section).find(([key]) => key.toLowerCase() === lower)?.[1]
}
const csv = (v) =>
  Array.isArray(v)
    ? v.map(text).filter((e) => e !== '')
    : String(v ?? '').split(LIST_SPLIT).map((e) => e.trim()).filter((e) => e !== '')
const directory_shape = (name) => {
  const match = DIR_SHAPE.exec(`${name}/`)
  return match === null
    ? { size: D_SIZE, scale: D_SCALE }
    : { size: positive_or(match[1], D_SIZE), scale: positive_or(match[3], D_SCALE) }
}
const normalize_type = (value) => {
  const raw = text(value).toLowerCase()
  return TYPES.find((entry) => entry.toLowerCase() === raw) ?? D_TYPE
}
const directory_of = (name, section) => {
  const shape = directory_shape(name)
  const size = positive_or(pick(section, 'Size'), shape.size)
  return Object.freeze({
    name,
    size,
    scale: positive_or(pick(section, 'Scale'), shape.scale),
    type: normalize_type(pick(section, 'Type')),
    min_size: positive_or(pick(section, 'MinSize'), size),
    max_size: positive_or(pick(section, 'MaxSize'), size),
    threshold: Math.max(0, number_or(pick(section, 'Threshold'), D_THRESHOLD)),
  })
}
const directory_names = (
  meta,
) => [...new Set([...csv(pick(meta, 'Directories')), ...csv(pick(meta, 'ScaledDirectories'))])]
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
const range_distance = (desired, low, high) => desired < low ? low - desired : desired > high ? desired - high : 0
const directory_distance = (directory, { target = 22 } = {}) => {
  const desired = Math.max(1, number_or(target, 22))
  if (directory.type === 'Scalable') {
    return range_distance(desired, directory.min_size * directory.scale, directory.max_size * directory.scale)
  }
  const physical = directory.size * directory.scale
  if (directory.type === 'Threshold') {
    const slack = directory.threshold * directory.scale
    return range_distance(desired, physical - slack, physical + slack)
  }
  return Math.abs(physical - desired)
}
export const directory_score = (directory, { target = 22, scale = 1 } = {}) => {
  const distance = directory_distance(directory, { target })
  const scale_distance = Math.abs(directory.scale - Math.max(0.1, number_or(scale, 1)))
  return distance * 1000 + scale_distance * 100 + (TYPE_RANK[directory.type] ?? TYPE_RANK.Threshold)
}
export const sort_directories = (directories, options = {}) =>
  [...directories].map((directory) => ({ directory, score: directory_score(directory, options) }))
    .sort((left, right) =>
      left.score - right.score ||
      (TYPE_RANK[left.directory.type] ?? 9) - (TYPE_RANK[right.directory.type] ?? 9) ||
      right.directory.size - left.directory.size || left.directory.name.localeCompare(right.directory.name)
    )
    .map((entry) => entry.directory)
