// components — the desktop pieces a session needs and the policy that decides
// where each one comes from: the host session, a system binary, or a bundled
// drop-in under share/dominux/contrib/bundle/<id>/.
//
// Resolution is pure. The session probes the filesystem and PATH, then hands
// this module a context; tests can call the same functions with a fake context.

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
    wm: ['i3-wm'], launcher: ['rofi'], terminal: ['stterm'], dbus: ['dbus'],
    sound: ['pipewire', 'wireplumber', 'pipewire-pulse'], portal: ['xdg-desktop-portal', 'xdg-desktop-portal-gtk'],
    secrets: ['gnome-keyring'], wallpaper: ['feh', 'x11-xserver-utils'],
  },
  fedora: {
    wm: ['i3'], launcher: ['rofi'], terminal: ['alacritty'], dbus: ['dbus-daemon'],
    sound: ['pipewire', 'wireplumber', 'pipewire-pulseaudio'], portal: ['xdg-desktop-portal', 'xdg-desktop-portal-gtk'],
    secrets: ['gnome-keyring'], wallpaper: ['feh', 'xsetroot'],
  },
  arch: {
    wm: ['i3-wm'], launcher: ['rofi'], terminal: ['alacritty'], dbus: ['dbus'],
    sound: ['pipewire', 'wireplumber', 'pipewire-pulse'], portal: ['xdg-desktop-portal', 'xdg-desktop-portal-gtk'],
    secrets: ['gnome-keyring'], wallpaper: ['feh', 'xorg-xsetroot'],
  },
  suse: {
    wm: ['i3'], launcher: ['rofi'], terminal: ['alacritty'], dbus: ['dbus-1'],
    sound: ['pipewire', 'wireplumber', 'pipewire-pulseaudio'], portal: ['xdg-desktop-portal', 'xdg-desktop-portal-gtk'],
    secrets: ['gnome-keyring'], wallpaper: ['feh', 'xsetroot'],
  },
  alpine: {
    wm: ['i3wm'], launcher: ['rofi'], terminal: ['st'], dbus: ['dbus'],
    sound: ['pipewire', 'wireplumber'], portal: ['xdg-desktop-portal', 'xdg-desktop-portal-gtk'],
    secrets: ['gnome-keyring'], wallpaper: ['feh', 'xsetroot'],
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

const first_present = (names, list) => {
  for (const name of names) {
    if (typeof list?.has === 'function' ? list.has(name) : (list ?? []).includes(name)) return name
  }
  return null
}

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

const disabled_entry = (component) => ({ id: component.id, component, mode: MODES.DISABLED, binary: null })
const builtin_entry = (component) => ({ id: component.id, component, mode: MODES.BUILTIN, binary: null })

export const resolve = (component, context = {}) => {
  const choice = choice_of(component, context)
  if (choice === 'off' || context.prefer === 'off' || context.prefer === 'disabled') return disabled_entry(component)
  const prefer = context.prefer ?? null
  const exact = choice !== null && choice !== 'inherit' ? choice : (prefer !== null && prefer !== 'inherit' ? prefer : null)
  if ((choice === 'inherit' || prefer === 'inherit') && component.inherit !== 'never') {
    return { id: component.id, component, mode: MODES.INHERIT, binary: null }
  }
  if (exact === null && inherited(component, context)) {
    return { id: component.id, component, mode: MODES.INHERIT, binary: null }
  }
  if (component.builtin === true && (exact === 'builtin' || exact === null)) return builtin_entry(component)
  const bundled_entry = exact === 'bundle' ? bundled(component, context) : null
  const found = bundled_entry ?? located(component, context)
  return found === null
    ? { id: component.id, component, mode: MODES.MISSING, binary: null }
    : { id: component.id, component, mode: found.mode, binary: found.binary }
}

export const resolve_all = (ids, context = {}) =>
  ids.filter((id) => COMPONENTS[id] !== undefined).map((id) => resolve(COMPONENTS[id], context))

export const by_id = (resolved) => Object.fromEntries(resolved.map((entry) => [entry.id, entry]))

export const component_env = (resolved, runtime) => {
  const env = {}
  const modes = Object.fromEntries(resolved.map((entry) => [entry.id, entry]))
  if (modes.dbus?.mode === MODES.SYSTEM || modes.dbus?.mode === MODES.BUNDLE || modes.dbus?.mode === MODES.BUILTIN) {
    env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${runtime}/bus`
  }
  if (modes.sound?.mode === MODES.SYSTEM || modes.sound?.mode === MODES.BUNDLE) {
    env.PIPEWIRE_RUNTIME_DIR = runtime
  }
  return env
}

export const packages_for = (id, manager = 'debian') => COMPONENTS[id]?.packages?.[manager] ?? []

const MANAGERS = Object.freeze([
  ['apt', 'debian'], ['dnf', 'fedora'], ['pacman', 'arch'], ['zypper', 'suse'], ['apk', 'alpine'],
])

export const package_manager = (binaries) => {
  for (const [binary, manager] of MANAGERS) {
    if (typeof binaries?.has === 'function' ? binaries.has(binary) : (binaries ?? []).includes(binary)) return manager
  }
  return 'debian'
}
