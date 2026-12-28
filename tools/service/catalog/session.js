export const server = Object.freeze({
  name: 'server',
  description: 'X11 server',
  scope: 'session',
  kind: 'session',
  provides: ['server'],
  exec: { binary: 'dominux-server', args: [] },
  inherit: 'never',
  prefer: 'system',
  ready: 'immediate',
  restart: 'no',
  fatal: true,
  enabledBy: ['dominux', 'minimal', 'bare'],
})

export const wm = Object.freeze({
  name: 'wm',
  description: 'window manager (profile)',
  scope: 'session',
  kind: 'session',
  component: 'wm',
  exec: { binary: 'i3', args: ['-c', '<generated>'] },
  inherit: 'never',
  prefer: 'system',
  requires: ['server'],
  after: ['server', 'dbus'],
  ready: 'immediate',
  restart: 'no',
  fatal: true,
  enabledBy: ['dominux', 'minimal'],
})

export const bar = Object.freeze({
  name: 'bar',
  description: 'dominux status bar',
  scope: 'session',
  kind: 'daemon',
  exec: { binary: 'dominux', args: ['bar'] },
  inherit: 'never',
  prefer: 'system',
  requires: ['server'],
  after: ['server', 'wm'],
  ready: 'immediate',
  restart: 'on-failure',
  enabledBy: ['dominux', 'minimal'],
})

export const launcher = Object.freeze({
  name: 'launcher',
  description: 'dominux launcher',
  scope: 'session',
  kind: 'daemon',
  component: 'launcher',
  exec: { binary: 'dominux', args: ['launcher', '--daemon'] },
  inherit: 'never',
  prefer: 'system',
  after: ['server', 'wm'],
  ready: 'immediate',
  restart: 'on-failure',
  enabledBy: ['dominux'],
})

export const theme = Object.freeze({
  name: 'theme',
  description: 'X resources from the dominux theme',
  scope: 'session',
  kind: 'oneshot',
  exec: { binary: 'xrdb', args: ['-merge', 'Xresources'] },
  inherit: 'never',
  prefer: 'system',
  after: ['wm'],
  ready: 'immediate',
  restart: 'no',
  enabledBy: ['dominux', 'minimal', 'bare'],
})

export const wallpaper = Object.freeze({
  name: 'wallpaper',
  description: 'set the desktop wallpaper',
  scope: 'session',
  kind: 'oneshot',
  component: 'wallpaper',
  exec: { binary: 'feh', args: ['--no-fehbg', '--bg-fill', '<wallpaper>'] },
  inherit: 'never',
  prefer: 'system',
  after: ['wm'],
  ready: 'immediate',
  restart: 'no',
  enabledBy: ['dominux', 'minimal', 'bare'],
})

export const dpi = Object.freeze({
  name: 'dpi',
  description: 'apply the session DPI resources',
  scope: 'session',
  kind: 'oneshot',
  exec: { binary: 'xrdb', args: ['-merge', 'Xft.dpi'] },
  inherit: 'never',
  prefer: 'system',
  after: ['wm'],
  ready: 'immediate',
  restart: 'no',
  enabledBy: ['dominux', 'minimal', 'bare'],
})

export const apps = Object.freeze({
  name: 'apps',
  description: 'profile applications',
  scope: 'session',
  kind: 'oneshot',
  exec: { binary: '/bin/sh', args: ['-c', 'true'] },
  inherit: 'never',
  prefer: 'system',
  after: ['wm'],
  ready: 'immediate',
  restart: 'no',
  enabledBy: ['dominux', 'minimal'],
})

export const update = Object.freeze({
  name: 'update',
  description: 'dominux release update',
  scope: 'user',
  kind: 'oneshot',
  exec: { binary: 'dominux', args: ['update'] },
  inherit: 'never',
  prefer: 'system',
  after: ['network-online.target'],
  ready: 'immediate',
  restart: 'no',
  enabledBy: [],
})
