export const bluetooth = Object.freeze({ name: 'bluetooth', description: 'dominux Bluetooth stack (HCI/L2CAP, org.bluez compatible)', scope: 'system',
  kind: 'daemon', provides: ['bluez'], exec: { builtin: 'bluetooth' }, inherit: 'host', prefer: 'builtin', requires: ['dbus-system'], after: ['dbus-system'],
  capabilities: ['CAP_NET_ADMIN', 'CAP_NET_RAW', 'CAP_NET_BIND_SERVICE'], user: 'root',
  runtimeDir: 'bluetooth', stateDir: '/var/lib/dominux/bluetooth', ready: 'dbus-name', readyName: 'org.bluez',
  readyBus: 'system', restart: 'on-failure', restartSec: 2, startLimit: { count: 3, intervalSec: 30 }, devices: ['/sys/class/bluetooth', '/dev/uhid'],
  health: { kind: 'dbus-name', name: 'org.bluez', bus: 'system' }, enabledBy: [],})
