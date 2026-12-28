export const mesh = Object.freeze({ name: 'mesh', description: 'dominux mesh agent', scope: 'user', kind: 'daemon', provides: ['mesh'],
  exec: { builtin: 'mesh' }, inherit: 'never', prefer: 'builtin', wants: ['dbus'], after: ['dbus'],
  sockets: [{ name: 'control', path: 'mesh/control', mode: 0o600 }], ready: 'notify',
  runtimeDir: 'mesh', stateDir: 'mesh', restart: 'on-failure', startLimit: { count: 3, intervalSec: 30 },
  health: { kind: 'socket', path: 'mesh/control' }, enabledBy: [],})
