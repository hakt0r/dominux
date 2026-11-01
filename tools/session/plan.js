// plan — turn a profile and a resolved component list into argv. No I/O: the
// session probes, this module decides, and the session spawns.

import { MODES, by_id as index_resolved, component_env } from './components.js'
import { font_family } from './fonts.js'
import { wallpaper_command } from './wallpaper.js'

const present = (entry) => entry !== undefined && entry.mode !== MODES.MISSING
const owned = (entry) => entry !== undefined && (entry.mode === MODES.SYSTEM || entry.mode === MODES.BUNDLE)
const binary = (entry) => entry?.binary ?? ''
const basename = (path) => String(path ?? '').split('/').pop()
const has_binary = (binaries, name) =>
  typeof binaries?.has === 'function' ? binaries.has(name) : (binaries ?? []).includes(name)

const SHELL_SAFE = /^[\w@%+=:,./-]+$/
const quote = (part) => (SHELL_SAFE.test(part) ? part : `'${String(part).replace(/'/g, `'\\''`)}'`)

export const shell_join = (parts) => parts.map(quote).join(' ')

export const launcher_command = (resolved, theme_dir, invocation = null) => {
  if (Array.isArray(invocation) && invocation.length > 0) return `${shell_join(invocation)} launcher`
  const entry = index_resolved(resolved).launcher
  if (!present(entry)) return null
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
  if (!present(entry)) return null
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

const dbus_command = (entry, runtime) => ({
  id: 'dbus',
  argv: [binary(entry), '--session', '--nofork', '--address', `unix:path=${runtime}/bus`],
  waitFor: `${runtime}/bus`,
  supervise: true,
})

const sound_commands = (resolved, binaries) => {
  const entry = index_resolved(resolved).sound
  if (!owned(entry)) return []
  if (entry.binary === 'pulseaudio') {
    return [{ id: 'sound', argv: ['pulseaudio', '--daemonize=no', '--exit-idle-time=-1', '--log-target=stderr'], supervise: true }]
  }
  const commands = [{ id: 'sound', argv: [binary(entry)], supervise: true }]
  if (has_binary(binaries, 'wireplumber')) commands.push({ id: 'sound-session', argv: ['wireplumber'], supervise: true })
  if (has_binary(binaries, 'pipewire-pulse')) commands.push({ id: 'sound-pulse', argv: ['pipewire-pulse'], supervise: true })
  return commands
}

const secrets_command = (resolved) => {
  const entry = index_resolved(resolved).secrets
  if (!owned(entry)) return []
  if (basename(entry.binary) === 'gnome-keyring-daemon') {
    return [{ id: 'secrets', argv: [binary(entry), '--replace', '--components=secrets', '--daemonize'], supervise: false }]
  }
  return [{ id: 'secrets', argv: [binary(entry), '--daemon'], supervise: false }]
}

export const daemon_commands = (resolved, binaries, runtime) => {
  const commands = []
  const dbus = index_resolved(resolved).dbus
  if (owned(dbus)) commands.push(dbus_command(dbus, runtime))
  commands.push(...sound_commands(resolved, binaries))
  commands.push(...secrets_command(resolved))
  return commands
}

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

export const session_env = (resolved, runtime, profile) => ({
  ...component_env(resolved, runtime),
  ...(profile.env ?? {}),
})

export const summarize = (resolved) =>
  resolved.map((entry) => ({ id: entry.id, mode: entry.mode, binary: entry.binary }))
