export const APPEARANCE_NAMESPACE = 'org.freedesktop.appearance'
const variant = (signature, value) => Object.freeze({ signature, value })
const appearance = () =>
  new Map([
    ['color-scheme', variant('u', 1)],
    ['contrast', variant('u', 0)],
  ])
export const default_settings = () => new Map([[APPEARANCE_NAMESPACE, appearance()]])
export const setting_value = (settings, namespace, key) => {
  const table = settings.get(namespace)
  if (table === undefined) return null
  return table.get(key) ?? null
}
export const settings_snapshot = (settings, namespaces) => {
  const chosen = Array.isArray(namespaces) && namespaces.length > 0 ? namespaces : [...settings.keys()]
  const snapshot = new Map()
  for (const namespace of chosen) {
    const table = settings.get(namespace)
    if (table !== undefined) snapshot.set(namespace, new Map(table))
  }
  return snapshot
}
