import { by_id as index_resolved, has_binary, MODES } from './components.js'
import { font_family } from './fonts.js'
import { wallpaper_command } from './wallpaper.js'
const owned_modes = new Set([MODES.SYSTEM, MODES.BUNDLE, 'builtin'])
const owned = (entry) => entry !== undefined && owned_modes.has(entry.mode)
const binary = (entry) => entry?.binary ?? ''
const entry_by = (resolved, names) => resolved.find((entry) => names.includes(entry.name ?? entry.id))
const SHELL_SAFE = /^[\w@%+=:,./-]+$/
const quote_part = (part) => (SHELL_SAFE.test(part) ? part : `'${String(part).replace(/'/g, `'\\''`)}'`)
export const shell_join = (parts) => parts.map(quote_part).join(' ')
const LAUNCHERS = Object.freeze({
  rofi: (theme_dir) => `rofi -config "${theme_dir}/rofi.rasi" -show drun`,
  bemenu: () => 'bemenu-run',
  fuzzel: () => 'fuzzel',
  dmenu: () => 'dmenu_run',
})
const TERMINALS = Object.freeze({
  alacritty: (theme_dir) => `alacritty --config-file "${theme_dir}/alacritty.toml"`,
  kitty: (theme_dir) => `kitty --config "${theme_dir}/kitty.conf"`,
  xterm: () => `xterm -fa '${font_family}' -fs 11`,
  urxvt: () => 'urxvt',
})
export const launcher_command = (resolved, theme_dir, invocation = null) => {
  if (Array.isArray(invocation) && invocation.length > 0) return `${shell_join(invocation)} launcher`
  const entry = index_resolved(resolved).launcher
  if (entry === undefined || entry.mode === MODES.MISSING) return null
  const build = LAUNCHERS[entry.binary]
  return build === undefined ? entry.binary : build(theme_dir)
}
export const terminal_command = (resolved, theme_dir) => {
  const entry = index_resolved(resolved).terminal
  if (entry === undefined || entry.mode === MODES.MISSING) return null
  const build = TERMINALS[entry.binary]
  return build === undefined ? binary(entry) : build(theme_dir)
}
const last_segment = (value) => String(value).split(/\s+/)[0].split('/').pop()
export const wm_command = (profile, config_path) => {
  if (profile.wm === 'none' || profile.wm === '') return null
  const requested = String(profile.wm)
  return last_segment(requested) === 'i3' ? `i3 -c "${config_path}"` : requested
}
export const bar_argv = (invocation, display) => [...invocation, 'bar', '--display', String(display)]
const xresources_command = (binaries, theme_dir) =>
  has_binary(binaries, 'xrdb')
    ? [{ id: 'xresources', argv: ['xrdb', '-merge', `${theme_dir}/Xresources`], supervise: false }]
    : []
const wallpaper_theme_command = (resolved, wallpaper_path) => {
  const entry = index_resolved(resolved).wallpaper
  if (!owned(entry)) return []
  const argv = wallpaper_command(entry.binary, wallpaper_path)
  return argv === null ? [] : [{ id: 'wallpaper', argv, supervise: false }]
}
export const theme_commands = (resolved, binaries, theme_dir, wallpaper_path) => [
  ...xresources_command(binaries, theme_dir),
  ...wallpaper_theme_command(resolved, wallpaper_path),
]
const dbus_session_env = (resolved, runtime) =>
  owned(entry_by(resolved, ['dbus'])) ? { DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus` } : {}
const sound_session_env = (resolved, runtime) =>
  owned(entry_by(resolved, ['audio', 'sound']))
    ? {
      PULSE_SERVER: `unix:${runtime}/pulse/native`,
      PIPEWIRE_REMOTE: `${runtime}/pipewire-0`,
      PIPEWIRE_RUNTIME_DIR: runtime,
    }
    : {}
const control_session_env = (resolved, runtime) => ({
  ...(owned(entry_by(resolved, ['notify'])) ? { DOMINUX_NOTIFY_CONTROL: `${runtime}/notify/control` } : {}),
  ...(owned(entry_by(resolved, ['sni'])) ? { DOMINUX_SNI_CONTROL: `${runtime}/sni/control` } : {}),
})
const session_managed = (resolved, name) =>
  resolved.some((row) => row?.name === name && row.manager === 'session' && row.mode !== 'inherit')
const keyring_session_env = (resolved, runtime) =>
  session_managed(resolved, 'secrets') ? { GNOME_KEYRING_CONTROL: `${runtime}/keyring` } : {}
export const session_env = (resolved, runtime, profile) => ({
  ...dbus_session_env(resolved, runtime),
  ...sound_session_env(resolved, runtime),
  ...control_session_env(resolved, runtime),
  ...keyring_session_env(resolved, runtime),
  ...(profile.env ?? {}),
})
export const summarize = (resolved) =>
  resolved.map((entry) => ({ id: entry.id ?? entry.name, mode: entry.mode, binary: entry.binary }))
