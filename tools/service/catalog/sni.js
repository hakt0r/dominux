export const sni = Object.freeze({ name: 'sni', description: 'StatusNotifierWatcher', scope: 'session', kind: 'daemon', provides: ['sni'],
  exec: { builtin: 'sni' }, inherit: 'host', prefer: 'builtin', wants: ['dbus'], after: ['dbus'],
  sockets: [{ name: 'control', path: 'sni/control', mode: 0o600, activation: 'eager' }],
  ready: 'dbus-name', readyName: 'org.kde.StatusNotifierWatcher', readyBus: 'session',
  restart: 'on-failure', health: { kind: 'socket', path: 'sni/control' }, enabledBy: ['dominux'],})
