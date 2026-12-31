export const SESSION_ENV = Object.freeze([
  { key: 'XDG_SESSION_TYPE', value: 'x11', why: 'apps must see an X11 session, not the host Wayland one' },
  {
    key: 'XDG_CURRENT_DESKTOP',
    value: 'dominux:GNOME',
    why: 'name dominux first; GNOME selects the GTK portal backend',
  },
  { key: 'XDG_SESSION_DESKTOP', value: 'dominux', why: 'name the session desktop to skip the host session env' },
  { key: 'DESKTOP_SESSION', value: 'dominux', why: 'stop host session agents and autostart' },
  { key: 'GDK_BACKEND', value: 'x11', why: 'force GTK onto X11' },
  { key: 'QT_QPA_PLATFORM', value: 'xcb', why: 'force Qt onto XCB' },
  { key: 'SDL_VIDEODRIVER', value: 'x11', why: 'force SDL onto X11' },
  { key: 'NO_AT_BRIDGE', value: '1', why: 'disable the AT-SPI bridge and its dbus chatter' },
  { key: 'MOZ_ENABLE_WAYLAND', value: '0', why: 'force the Firefox family onto X11' },
])
export const THEME_ENV = Object.freeze([{
  key: 'DOMINUX_THEME',
  value: 'dominux',
  why: 'mark the bundled theme for session helpers',
}, { key: 'XCURSOR_SIZE', value: '24', why: 'one cursor size across toolkits' }])
export const UNSET_ENV = Object.freeze([
  { key: 'WAYLAND_DISPLAY', why: 'a host Wayland display makes apps try the host compositor' },
  { key: 'XDG_ACTIVATION_TOKEN', why: 'a leaked host token makes apps report a stale launch' },
  { key: 'DESKTOP_STARTUP_ID', why: 'a host startup id makes apps think the host launcher owns them' },
  { key: 'GDK_SCALE', why: 'a host HiDPI scale double-scales GTK in the nested server' },
])
export const wayland_display = (display) => `dominux-${display}-wayland`
const wayland_on = (wayland) => wayland !== false && wayland !== null && wayland !== undefined
const unset_for = (wayland) =>
  UNSET_ENV.map(({ key }) => key).filter((key) => !(wayland_on(wayland) && key === 'WAYLAND_DISPLAY'))
const USER_RUNTIME = /^\/run\/user\/(\d+)(?:\/|$)/
const user_runtime_of = (runtime) => {
  const match = USER_RUNTIME.exec(String(runtime ?? ''))
  return match === null ? null : `/run/user/${match[1]}`
}
const base_env = (display, runtime, socket, session, nested, keepRuntime, runtime_dir) => {
  const set = Object.fromEntries([...SESSION_ENV, ...THEME_ENV].map(({ key, value }) => [key, value]))
  set.DISPLAY = `:${display}`
  set.I3SOCK = socket
  if (session !== undefined) set.DOMINUX_SESSION = String(session)
  if (nested === true) set.DOMINUX_NESTED = '1'
  const host_runtime = runtime_dir || user_runtime_of(runtime)
  if (nested !== true && keepRuntime !== true && host_runtime !== null && host_runtime !== '') {
    set.XDG_RUNTIME_DIR = host_runtime
  }
  return set
}
const apply_wayland = (set, display, wayland) => {
  if (!wayland_on(wayland)) return
  set.XDG_SESSION_TYPE = 'wayland'
  set.WAYLAND_DISPLAY = typeof wayland === 'string' ? wayland : wayland_display(display)
}
export const build_env = ({
  display,
  runtime,
  socket,
  session,
  extra,
  nested = false,
  keepRuntime = false,
  wayland = false,
  runtime_dir = null,
  extra_unset = [],
}) => {
  const set = base_env(display, runtime, socket, session, nested, keepRuntime, runtime_dir)
  apply_wayland(set, display, wayland)
  const unset = [...new Set([...unset_for(wayland), ...extra_unset])]
  return { set: { ...set, ...(extra ?? {}) }, unset }
}
export const env_prefix = (unset) => unset.length === 0 ? '' : `env ${unset.map((key) => `-u ${key}`).join(' ')} `
