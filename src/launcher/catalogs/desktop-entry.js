// desktop-entry — the Desktop Entry spec, reduced to what a launcher needs:
// groups, locale-picked values, Exec quoting and field codes. Pure text in, a
// record out; no filesystem and no clock.

const GROUP = /^\[([^\]]+)\]$/
const PAIR = /^([A-Za-z0-9-]+)(\[[^\]]+\])?=(.*)$/
const FIELD_CODES = new Set(['f', 'F', 'u', 'U', 'i', 'c', 'k'])
const ESCAPES = Object.freeze({ '"': '"', '`': '`', '$': '$', '\\': '\\' })
const ICON_FLAG = '--icon'

export const parse_desktop = (text) => {
  const groups = new Map()
  let current = null
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const group = GROUP.exec(trimmed)
    if (group !== null) {
      current = group[1]
      if (!groups.has(current)) groups.set(current, new Map())
      continue
    }
    const pair = PAIR.exec(trimmed)
    if (current === null || pair === null) continue
    groups.get(current).set(`${pair[1]}${pair[2] ?? ''}`, pair[3].trim())
  }
  return groups
}

const locale_keys = (locale) => {
  const value = String(locale ?? '').split('.')[0]
  if (value === '') return []
  const language = value.split('_')[0]
  return language === value ? [value] : [value, language]
}

export const pick = (map, key, locale = '') => {
  for (const suffix of locale_keys(locale)) {
    const found = map.get(`${key}[${suffix}]`)
    if (found !== undefined) return found
  }
  return map.get(key) ?? ''
}

export const split_exec = (value) => {
  const text = String(value ?? '')
  const args = []
  let current = ''
  let quoted = false
  let started = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted) {
      if (character === '\\') {
        const next = text[index + 1] ?? ''
        current += ESCAPES[next] ?? `\\${next}`
        index += 1
      } else if (character === '"') quoted = false
      else current += character
      continue
    }
    if (character === '"') {
      quoted = true
      started = true
      continue
    }
    if (/\s/.test(character)) {
      if (started) args.push(current)
      current = ''
      started = false
      continue
    }
    current += character
    started = true
  }
  if (started) args.push(current)
  return args
}

const field_arg = (code, context) => {
  if (code === 'i') return context.icon === '' ? [] : [ICON_FLAG, context.icon]
  if (code === 'c') return context.name === '' ? [] : [context.name]
  if (code === 'k') return context.path === '' ? [] : [context.path]
  return context.file === null ? [] : [context.file]
}

const expand_arg = (arg, context) => {
  if (!arg.includes('%')) return [arg]
  if (arg === '%%') return ['%']
  if (arg.length !== 2 || !FIELD_CODES.has(arg[1])) return []
  return field_arg(arg[1], context)
}

export const expand_fields = (args, context = {}) => {
  const filled = { name: '', icon: '', path: '', file: null, ...context }
  return args.flatMap((arg) => expand_arg(arg, filled))
}

const bool_of = (value) => value === 'true'

const list_of = (value) =>
  String(value ?? '')
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')

const action_of = (groups, id, locale) => {
  const group = groups.get(`Desktop Action ${id}`)
  if (group === undefined) return null
  const exec = pick(group, 'Exec', locale)
  if (exec === '') return null
  return Object.freeze({ id, label: pick(group, 'Name', locale) || id, exec })
}

export const desktop_entry = (groups, { id = '', path = '', locale = '' } = {}) => {
  const main = groups.get('Desktop Entry')
  if (main === undefined) return null
  if ((main.get('Type') ?? 'Application') !== 'Application') return null
  const exec = pick(main, 'Exec', locale)
  if (exec === '') return null
  const actions = list_of(main.get('Actions')).map((name) => action_of(groups, name, locale))
  return Object.freeze({
    id,
    path,
    name: pick(main, 'Name', locale) || id,
    genericName: pick(main, 'GenericName', locale),
    comment: pick(main, 'Comment', locale),
    icon: main.get('Icon') ?? '',
    exec,
    terminal: bool_of(main.get('Terminal')),
    workingDir: main.get('Path') ?? '',
    tryExec: main.get('TryExec') ?? '',
    noDisplay: bool_of(main.get('NoDisplay')),
    hidden: bool_of(main.get('Hidden')),
    onlyShowIn: Object.freeze(list_of(main.get('OnlyShowIn'))),
    notShowIn: Object.freeze(list_of(main.get('NotShowIn'))),
    categories: Object.freeze(list_of(main.get('Categories'))),
    keywords: Object.freeze(list_of(main.get('Keywords'))),
    actions: Object.freeze(actions.filter((action) => action !== null)),
  })
}

export const visible_in = (entry, current = null) => {
  if (!Array.isArray(current) || current.length === 0) return true
  if (entry.notShowIn.some((name) => current.includes(name))) return false
  return entry.onlyShowIn.length === 0 || entry.onlyShowIn.some((name) => current.includes(name))
}
