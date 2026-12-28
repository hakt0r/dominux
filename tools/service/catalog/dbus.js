export const dbus = Object.freeze({ name: 'dbus', description: 'dominux session bus', scope: 'session', kind: 'daemon', provides: ['dbus'],
  component: 'dbus', exec: { builtin: 'dbus' }, inherit: 'nested', prefer: 'builtin',
  sockets: [{ name: 'bus', path: 'bus', mode: 0o600, activation: 'eager' }], ready: 'notify',
  restart: 'on-failure', fatal: false, backoff: { initialMs: 500, factor: 2, maxMs: 8000 },
  startLimit: { count: 5, intervalSec: 10 }, health: { kind: 'socket', path: 'bus' }, enabledBy: ['dominux'],})
export const dbus_system = Object.freeze({ name: 'dbus-system', description: 'dominux system bus', scope: 'system', kind: 'daemon',
  provides: ['dbus-system'], component: null, exec: { builtin: 'dbus' }, inherit: 'host', prefer: 'builtin',
  sockets: [{ name: 'bus', path: '/run/dbus/system_bus_socket', mode: 0o666, activation: 'eager' }],
  ready: 'notify', readyTimeoutSec: 30, user: 'root', group: 'root', runtimeDir: 'dbus-system',
  stateDir: 'dbus-system', restart: 'on-failure', restartSec: 2, startLimit: { count: 5, intervalSec: 10 },
  health: { kind: 'dbus-name', name: 'org.freedesktop.DBus', bus: 'system' }, enabledBy: [],})
