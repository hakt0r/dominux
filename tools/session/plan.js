// plan — turn a profile and a resolved component list into argv. No I/O: the
// session probes, this module decides, and the session spawns.

import { MODES, by_id as index_resolved } from './components.js'
import { font_family } from './fonts.js'
import { wallpaper_command } from './wallpaper.js'

const owned_modes = new Set([MODES.SYSTEM, MODES.BUNDLE, 'builtin'])
const owned = (entry) => entry !== undefined && owned_modes.has(entry.mode)
const binary = (entry) => entry?.binary ?? ''
const entry_by = (resolved, names) => resolved.find((entry) => names.includes(entry.name ?? entry.id))

export const shell_join = (parts) => parts.map(quote_part).join(' ')

const SHELL_SAFE = /^[\w@%+=:,./-]+$/
const quote_part = (part) => (SHELL_SAFE.test(part) ? part : `'${String(part).replace(/'/g, `'\\''`)}'`)

export const launcher_command = (resolved, theme_dir, invocation = null) => {
  if (Array.isArray(invocation) && invocation.length > 0) return `${shell_join(invocation)} launcher`
  const entry = index_resolved(resolved).launcher
  if (entry === undefined || entry.mode === MODES.MISSING) return null
  switch (entry.binary) {
    case 'rofi': return `rofi -config "${theme_dir}/rofi.rasi" -show drun`
    case 'bemenu': return 'bemenu-run'
    case 'fuzzel': return 'fuzzel'
    case 'dmenu': return 'dmenu_run'
    default: return entry.binary
  }
}

export const terminal_command = (resolved, theme_dir) => {
  const entry = index_resolved(resolved).terminal
  if (entry === undefined || entry.mode === MODES.MISSING) return null
  switch (entry.binary) {
    case 'alacritty': return `alacritty --config-file "${theme_dir}/alacritty.toml"`
    case 'kitty': return `kitty --config "${theme_dir}/kitty.conf"`
    case 'xterm': return `xterm -fa '${font_family}' -fs 11`
    case 'urxvt': return 'urxvt'
    default: return binary(entry)
  }
}

export const wm_command = (profile, config_path) => {
  if (profile.wm === 'none' || profile.wm === '') return null
  const requested = String(profile.wm)
  const base = requested.split(/\s+/)[0].split('/').pop()
  return base === 'i3' ? `i3 -c "${config_path}"` : requested
}

export const bar_argv = (invocation, display) => [...invocation, 'bar', '--display', String(display)]

export const theme_commands = (resolved, binaries, theme_dir, wallpaper_path) => {
  const commands = []
  if (has_binary(binaries, 'xrdb')) commands.push({ id: 'xresources', argv: ['xrdb', '-merge', `${theme_dir}/Xresources`], supervise: false })
  const entry = index_resolved(resolved).wallpaper
  if (owned(entry)) {
    const argv = wallpaper_command(entry.binary, wallpaper_path)
    if (argv !== null) commands.push({ id: 'wallpaper', argv, supervise: false })
  }
  return commands
}

const has_binary = (binaries, name) =>
  typeof binaries?.has === 'function' ? binaries.has(name) : (binaries ?? []).includes(name)

export const session_env = (resolved, runtime, profile) => {
  const env = {}
  const dbus = entry_by(resolved, ['dbus'])
  if (owned(dbus)) env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${runtime}/bus`
  const audio = entry_by(resolved, ['audio', 'sound'])
  if (owned(audio)) {
    env.PULSE_SERVER = `unix:${runtime}/pulse/native`
    env.PIPEWIRE_REMOTE = `${runtime}/pipewire-0`
    env.PIPEWIRE_RUNTIME_DIR = runtime
  }
  if (owned(entry_by(resolved, ['notify']))) env.DOMINUX_NOTIFY_CONTROL = `${runtime}/notify/control`
  if (owned(entry_by(resolved, ['sni']))) env.DOMINUX_SNI_CONTROL = `${runtime}/sni/control`
  return { ...env, ...(profile.env ?? {}) }
}

export const summarize = (resolved) =>
  resolved.map((entry) => ({ id: entry.id ?? entry.name, mode: entry.mode, binary: entry.binary }))
