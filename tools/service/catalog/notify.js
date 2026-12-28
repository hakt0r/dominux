export const notify = Object.freeze({ name: 'notify', description: 'freedesktop notification service', scope: 'session', kind: 'daemon',
  provides: ['notify'], exec: { builtin: 'notify' }, inherit: 'host', prefer: 'builtin', wants: ['dbus'], requires: ['server'], after: ['dbus', 'server'],
  sockets: [{ name: 'control', path: 'notify/control', mode: 0o600, activation: 'eager' }],
  ready: 'dbus-name', readyName: 'org.freedesktop.Notifications', readyBus: 'session',
  restart: 'on-failure', health: { kind: 'socket', path: 'notify/control' }, enabledBy: ['dominux'],})
