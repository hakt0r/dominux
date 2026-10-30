// noise-patterns — the fixed bucket table for dominux session noise.
//
// One entry per known class of line. `pattern` is a case-insensitive regex
// source; the first match in array order wins, so specific classes sit above
// the generic server log-level buckets. `severity` is 'error' (counts against
// the budget), 'warn' (noise worth watching) or 'info' (expected chatter).

export const UNMATCHED = Object.freeze({ id: 'unmatched', owner: 'unknown', severity: 'warn' })

export const PATTERNS = Object.freeze([
  { id: 'glx-fbconfig', pattern: 'no matching fbconfigs or visuals', owner: 'glx', severity: 'error' },
  { id: 'glx-dri3', pattern: 'failed to create dri3 screen', owner: 'glx', severity: 'error' },
  { id: 'glx-drisw', pattern: 'failed to create drisw screen', owner: 'glx', severity: 'error' },
  { id: 'glx-driver', pattern: 'failed to load driver|radeonsi', owner: 'glx', severity: 'error' },
  { id: 'glx-libgl', pattern: 'libgl error', owner: 'glx', severity: 'error' },
  { id: 'glx-xcb', pattern: 'extra reply data|broken x extension|aborting, sorry|xcb_io|_xreply', owner: 'glx', severity: 'error' },
  { id: 'xkb-load', pattern: 'error loading (new keyboard description|keymap)', owner: 'xkb', severity: 'error' },
  { id: 'glx-absent', pattern: "couldn't find rgb glx visual", owner: 'app', severity: 'info' },
  { id: 'server-crash', pattern: 'typeerror|referenceerror|engine error', owner: 'expected', severity: 'error' },
  { id: 'app-fontset', pattern: 'missing charsets in string to fontset|unable to load any usable fontset', owner: 'app', severity: 'warn' },
  { id: 'app-compositor', pattern: 'unable to connect to the compositor|wayland_display', owner: 'app', severity: 'warn' },
  { id: 'wm-keysym', pattern: 'could not translate string to key symbol', owner: 'wm', severity: 'warn' },
  { id: 'wm-cairo', pattern: 'is not initialized, skipping drawing', owner: 'wm', severity: 'warn' },
  { id: 'session-polkit', pattern: 'polkit', owner: 'session', severity: 'warn' },
  { id: 'session-keyring', pattern: 'keyring', owner: 'session', severity: 'warn' },
  { id: 'session-enved', pattern: 'enved', owner: 'session', severity: 'warn' },
  { id: 'session-dconf', pattern: 'dconf', owner: 'session', severity: 'warn' },
  { id: 'session-scope-bus', pattern: 'user scope bus|failed to connect to session bus', owner: 'session', severity: 'warn' },
  { id: 'session-dbus-name', pattern: 'distributor service name already in use|name already in use', owner: 'session', severity: 'warn' },
  { id: 'session-dbus-address', pattern: 'address already in use|process already running', owner: 'session', severity: 'warn' },
  { id: 'session-autostart', pattern: 'kdeconnect|xwaylandvideobridge|xbindkeys|openrgb|blueman|evolution-alarm-notify', owner: 'session', severity: 'warn' },
  { id: 'server-error', pattern: '\\bERROR\\b', owner: 'expected', severity: 'error' },
  { id: 'server-warn', pattern: '\\bWARN\\b', owner: 'expected', severity: 'warn' },
  { id: 'server-info', pattern: '\\bINFO\\b', owner: 'expected', severity: 'info' },
])

const COMPILED = PATTERNS.map((entry) => ({ ...entry, regex: new RegExp(entry.pattern, 'i') }))

export const BUCKETS = [...PATTERNS, UNMATCHED]

export const classify = (line) => {
  for (const entry of COMPILED) {
    if (entry.regex.test(line)) return entry
  }
  return UNMATCHED
}
