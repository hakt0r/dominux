export const MODES = Object.freeze({
  INHERIT: 'inherit',
  BUILTIN: 'builtin',
  SYSTEM: 'system',
  BUNDLE: 'bundle',
  DISABLED: 'disabled',
  MISSING: 'missing',
})
const PACKAGES = Object.freeze({
  debian: {
    wm: ['i3-wm'],
    launcher: ['rofi'],
    terminal: ['stterm'],
    dbus: ['dbus'],
    sound: ['pipewire', 'wireplumber', 'pipewire-pulse'],
    portal: ['xdg-desktop-portal', 'xdg-desktop-portal-gtk'],
    secrets: ['gnome-keyring'],
    wallpaper: ['feh', 'x11-xserver-utils'],
  },
  fedora: {
    wm: ['i3'],
    launcher: ['rofi'],
    terminal: ['alacritty'],
    dbus: ['dbus-daemon'],
    sound: ['pipewire', 'wireplumber', 'pipewire-pulseaudio'],
    portal: ['xdg-desktop-portal', 'xdg-desktop-portal-gtk'],
    secrets: ['gnome-keyring'],
    wallpaper: ['feh', 'xsetroot'],
  },
  arch: {
    wm: ['i3-wm'],
    launcher: ['rofi'],
    terminal: ['alacritty'],
    dbus: ['dbus'],
    sound: ['pipewire', 'wireplumber', 'pipewire-pulse'],
    portal: ['xdg-desktop-portal', 'xdg-desktop-portal-gtk'],
    secrets: ['gnome-keyring'],
    wallpaper: ['feh', 'xorg-xsetroot'],
  },
  suse: {
    wm: ['i3'],
    launcher: ['rofi'],
    terminal: ['alacritty'],
    dbus: ['dbus-1'],
    sound: ['pipewire', 'wireplumber', 'pipewire-pulseaudio'],
    portal: ['xdg-desktop-portal', 'xdg-desktop-portal-gtk'],
    secrets: ['gnome-keyring'],
    wallpaper: ['feh', 'xsetroot'],
  },
  alpine: {
    wm: ['i3wm'],
    launcher: ['rofi'],
    terminal: ['st'],
    dbus: ['dbus'],
    sound: ['pipewire', 'wireplumber'],
    portal: ['xdg-desktop-portal', 'xdg-desktop-portal-gtk'],
    secrets: ['gnome-keyring'],
    wallpaper: ['feh', 'xsetroot'],
  },
})
const target = (id, label, extra) => ({
  id,
  label,
  kind: 'tool',
  inherit: 'never',
  binaries: [],
  paths: [],
  inheritEnv: [],
  sockets: [],
  packages: Object.fromEntries(Object.entries(PACKAGES).map(([name, table]) => [name, table[id] ?? []])),
  ...extra,
})
export const COMPONENTS = Object.freeze({
  wm: target('wm', 'window manager', {
    binaries: ['i3', 'openbox', 'fluxbox', 'twm'],
  }),
  launcher: target('launcher', 'launcher', {
    binaries: ['rofi', 'bemenu', 'fuzzel', 'dmenu'],
  }),
  terminal: target('terminal', 'terminal', {
    binaries: ['st', 'alacritty', 'kitty', 'foot', 'wezterm', 'urxvt', 'xterm', 'terminator', 'gnome-terminal'],
  }),
  wallpaper: target('wallpaper', 'wallpaper setter', {
    binaries: ['feh', 'xwallpaper', 'hsetroot', 'nitrogen', 'display', 'xsetroot'],
  }),
  dbus: target('dbus', 'session bus', {
    kind: 'daemon',
    inherit: 'nested',
    builtin: true,
    binaries: ['dbus-daemon'],
    inheritEnv: ['DBUS_SESSION_BUS_ADDRESS'],
    sockets: ['bus'],
  }),
  sound: target('sound', 'sound server', {
    kind: 'daemon',
    inherit: 'nested',
    binaries: ['pipewire', 'pulseaudio'],
    inheritEnv: ['PIPEWIRE_REMOTE', 'PULSE_SERVER'],
    sockets: ['pipewire-0', 'pulse/native'],
  }),
  portal: target('portal', 'desktop portal', {
    kind: 'bus',
    inherit: 'nested',
    binaries: ['xdg-desktop-portal'],
    paths: ['/usr/libexec/xdg-desktop-portal', '/usr/libexec/xdg-desktop-portal-gtk'],
    inheritEnv: ['DBUS_SESSION_BUS_ADDRESS'],
  }),
  secrets: target('secrets', 'secret service', {
    kind: 'bus',
    inherit: 'nested',
    binaries: ['gnome-keyring-daemon', 'kwalletd6', 'kwalletd5'],
    paths: ['/usr/libexec/gnome-keyring-daemon', '/usr/libexec/kwalletd6', '/usr/libexec/kwalletd5'],
  }),
})
export const has_binary = (list, name) => typeof list?.has === 'function' ? list.has(name) : (list ?? []).includes(name)
const first_present = (names, list) => names.find((name) => has_binary(list, name)) ?? null
const inherited = (component, context) => {
  if (component.inherit !== 'nested') return false
  if (context.nested !== true) return false
  if (component.inheritEnv.some((key) => typeof context.env?.[key] === 'string' && context.env[key] !== '')) return true
  if (component.sockets.some((relative) => context.sockets?.has(relative) === true)) return true
  return component.kind === 'bus' && context.inheritedBus === true
}
const bundled = (component, context) => {
  for (const name of component.binaries) {
    const path = context.bundle?.[`${component.id}/${name}`]
    if (typeof path === 'string') return { mode: MODES.BUNDLE, binary: path }
  }
  return null
}
const located = (component, context) => {
  const system = first_present(component.binaries, context.binaries ?? [])
  if (system !== null) return { mode: MODES.SYSTEM, binary: system }
  const absolute = first_present(component.paths ?? [], context.paths ?? [])
  if (absolute !== null) return { mode: MODES.SYSTEM, binary: absolute }
  return bundled(component, context)
}
const choice_of = (component, context) => {
  const raw = context.services?.[component.id] ?? context[component.id] ?? null
  if (raw === false || raw === 'off' || raw === 'disabled') return 'off'
  if (raw === 'external') return 'system'
  return typeof raw === 'string' && raw !== '' ? raw : null
}
const entry = (component, mode, binary = null) => ({ id: component.id, component, mode, binary })
const disabled_entry = (component) => entry(component, MODES.DISABLED)
const builtin_entry = (component) => entry(component, MODES.BUILTIN)
const exact_mode = (choice, prefer) =>
  choice !== null && choice !== 'inherit' ? choice : (prefer !== null && prefer !== 'inherit' ? prefer : null)
export const resolve = (component, context = {}) => {
  const choice = choice_of(component, context)
  if (choice === 'off' || context.prefer === 'off' || context.prefer === 'disabled') return disabled_entry(component)
  const prefer = context.prefer ?? null
  if ((choice === 'inherit' || prefer === 'inherit') && component.inherit !== 'never') {
    return entry(component, MODES.INHERIT)
  }
  const exact = exact_mode(choice, prefer)
  if (exact === null && inherited(component, context)) return entry(component, MODES.INHERIT)
  if (component.builtin === true && (exact === 'builtin' || exact === null)) return builtin_entry(component)
  const bundled_entry = exact === 'bundle' ? bundled(component, context) : null
  const found = bundled_entry ?? located(component, context)
  return found === null ? entry(component, MODES.MISSING) : entry(component, found.mode, found.binary)
}
export const resolve_all = (ids, context = {}) =>
  ids.filter((id) => COMPONENTS[id] !== undefined).map((id) => resolve(COMPONENTS[id], context))
export const by_id = (resolved) => Object.fromEntries(resolved.map((entry) => [entry.id, entry]))
const bus_enabled = (mode) => mode === MODES.SYSTEM || mode === MODES.BUNDLE || mode === MODES.BUILTIN
const sound_enabled = (mode) => mode === MODES.SYSTEM || mode === MODES.BUNDLE
export const component_env = (resolved, runtime) => {
  const modes = Object.fromEntries(resolved.map((entry) => [entry.id, entry]))
  return {
    ...(bus_enabled(modes.dbus?.mode) ? { DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus` } : {}),
    ...(sound_enabled(modes.sound?.mode) ? { PIPEWIRE_RUNTIME_DIR: runtime } : {}),
  }
}
export const packages_for = (id, manager = 'debian') => COMPONENTS[id]?.packages?.[manager] ?? []
const MANAGERS = Object.freeze([['apt', 'debian'], ['dnf', 'fedora'], ['pacman', 'arch'], ['zypper', 'suse'], [
  'apk',
  'alpine',
]])
export const package_manager = (binaries) => {
  for (const [binary, manager] of MANAGERS) if (has_binary(binaries, binary)) return manager
  return 'debian'
}
