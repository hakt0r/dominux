// wallpaper — the argv that puts a bundled image on the root window.

import { PALETTE } from './palette.js'

export const SETTERS = Object.freeze({
  feh: (path) => ['feh', '--no-fehbg', '--bg-fill', path],
  xwallpaper: (path) => ['xwallpaper', '--zoom', path],
  hsetroot: (path) => ['hsetroot', '-fill', path],
  nitrogen: (path) => ['nitrogen', '--set-scaled', '--save', path],
  display: (path) => ['display', '-window', 'root', path],
  xsetroot: () => ['xsetroot', '-solid', PALETTE.bg],
})

export const setter_command = (binary, path) => {
  const build = SETTERS[binary]
  return build === undefined ? null : build(path)
}

export const wallpaper_command = (binary, path) => {
  if (binary === 'xsetroot') return SETTERS.xsetroot()
  if (path === null || path === undefined) return null
  return setter_command(binary, path)
}
