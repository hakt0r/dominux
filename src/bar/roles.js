export const ROLE_NAMES = Object.freeze(['dock', 'notify', 'sni'])

const names_of = (value) => {
  if (value === null || value === undefined) return null
  const raw = Array.isArray(value) ? value.join(',') : String(value)
  if (raw.trim() === '') return Object.freeze([])
  return Object.freeze([...new Set(
    raw.split(',').map((name) => name.trim().toLowerCase()).filter((name) => ROLE_NAMES.includes(name)),
  )])
}

export const parse_roles = names_of

export const resolve_roles = ({ primary = false, config = {}, roles = null } = {}) => {
  const pinned = names_of(roles)
  const owned = (name) => (pinned === null ? primary === true : pinned.includes(name))
  const tray = config?.tray !== false
  const sni = tray && config?.sni !== false
  return Object.freeze({
    dock: owned('dock') && tray && config?.dock !== false,
    notifications: owned('notify') && config?.notifications !== false,
    watcher: owned('sni') && sni,
    sni: owned('sni') && sni,
  })
}
