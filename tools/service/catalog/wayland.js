export const wayland = Object.freeze({
  name: 'wayland',
  description: 'waylandX host (in-server)',
  scope: 'session',
  kind: 'inproc',
  provides: ['wayland'],
  exec: null,
  inherit: 'never',
  ready: 'immediate',
  restart: 'no',
  enabledBy: ['dominux'],
})
