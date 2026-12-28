export const portal = Object.freeze({ name: 'portal', description: 'xdg-desktop-portal', scope: 'session', kind: 'daemon', provides: ['portal'],
  component: 'portal', exec: { binary: 'xdg-desktop-portal', args: [] }, inherit: 'nested', prefer: 'system',
  wants: ['dbus'], after: ['dbus'], ready: 'dbus-name', readyName: 'org.freedesktop.portal.Desktop',
  readyBus: 'session', restart: 'on-failure', enabledBy: ['dominux'],})
