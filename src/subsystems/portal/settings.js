import { env as runtime_env } from 'rt:io'
export const APPEARANCE_NAMESPACE = 'org.freedesktop.appearance'
export const DESKTOP_INTERFACE_NAMESPACE = 'org.gnome.desktop.interface'
export const GNOME_INTERFACE_NAMESPACE = DESKTOP_INTERFACE_NAMESPACE
export const INTERFACE_NAMESPACE = DESKTOP_INTERFACE_NAMESPACE
export const DEFAULT_ICON_THEME = 'Adwaita'
const DEFAULT_INTERFACE = Object.freeze({
  'gtk-theme': 'Adwaita',
  'font-name': 'Sans 10',
  'monospace-font-name': 'Monospace 10',
  'cursor-theme': 'Adwaita',
  'cursor-size': 24,
  'enable-animations': true,
})
const variant = (signature, value) => Object.freeze({ signature, value })
const text = (value) => String(value ?? '').trim()
const env_reader = (env) =>
  typeof env === 'function'
    ? env
    : env !== null && env !== undefined && typeof env === 'object'
    ? (name) => env[name] ?? null
    : runtime_env
const icon_theme_of = (options = {}) => {
  const read_env = env_reader(options.env ?? options.get_env)
  for (
    const candidate of [
      options.icon_theme,
      options.iconTheme,
      options['icon-theme'],
      read_env?.('DOMINUX_ICON_THEME'),
    ]
  ) {
    const name = text(candidate)
    if (name !== '') return name
  }
  return DEFAULT_ICON_THEME
}
const appearance = () =>
  new Map([
    ['color-scheme', variant('u', 1)],
    ['contrast', variant('u', 0)],
  ])
const interface_table = (icon_theme) =>
  new Map([
    ['icon-theme', variant('s', icon_theme)],
    ['gtk-theme', variant('s', DEFAULT_INTERFACE['gtk-theme'])],
    ['font-name', variant('s', DEFAULT_INTERFACE['font-name'])],
    ['monospace-font-name', variant('s', DEFAULT_INTERFACE['monospace-font-name'])],
    ['cursor-theme', variant('s', DEFAULT_INTERFACE['cursor-theme'])],
    ['cursor-size', variant('i', DEFAULT_INTERFACE['cursor-size'])],
    ['enable-animations', variant('b', DEFAULT_INTERFACE['enable-animations'])],
  ])
export const default_settings = (options = {}) =>
  new Map([
    [APPEARANCE_NAMESPACE, appearance()],
    [DESKTOP_INTERFACE_NAMESPACE, interface_table(icon_theme_of(options))],
  ])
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
