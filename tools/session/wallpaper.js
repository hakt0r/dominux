// wallpaper — a generated dominux background and the argv that puts it on the
// root window. Nothing binary ships: the PPM is built from the CI palette at
// session start and cached, so the release stays text-only.

import { PALETTE, hex, shade } from './palette.js'

export const WALLPAPER_WIDTH = 480
export const WALLPAPER_HEIGHT = 270
const GRID = 24

const HEADER_BYTES = (width, height) => new TextEncoder().encode(`P6\n${width} ${height}\n255\n`)
const mix = (from, to, amount) => shade(from, to, amount)

const accent_at = (x, y, width, height) => {
  const diagonal = (x / width + y / height) / 2
  const first = mix(PALETTE.surface, PALETTE.border, Math.min(1, diagonal * 1.6))
  return diagonal < 0.5
    ? mix(PALETTE.bg, PALETTE.violet, diagonal * 0.9)
    : mix(PALETTE.violet, PALETTE.accent, (diagonal - 0.5) * 0.9)
}

export const wallpaper_ppm = (width = WALLPAPER_WIDTH, height = WALLPAPER_HEIGHT) => {
  const header = HEADER_BYTES(width, height)
  const pixels = new Uint8Array(width * height * 3)
  const bg = hex(PALETTE.bg)
  const stripe = hex(PALETTE.selection)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 3
      const glow = Math.hypot(x / width - 0.72, y / height - 0.3)
      const falloff = Math.max(0, 1 - glow * 1.5)
      const source = falloff > 0.08 ? accent_at(x, y, width, height) : bg
      const grid = (x % GRID === 0 || y % GRID === 0) ? 0.12 : 0
      pixels[offset] = Math.round(source[0] * (1 - grid) + stripe[0] * grid)
      pixels[offset + 1] = Math.round(source[1] * (1 - grid) + stripe[1] * grid)
      pixels[offset + 2] = Math.round(source[2] * (1 - grid) + stripe[2] * grid)
    }
  }
  const image = new Uint8Array(header.length + pixels.length)
  image.set(header, 0)
  image.set(pixels, header.length)
  return image
}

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

export const wallpaper_path = (cache_dir) => `${cache_dir}/wallpaper.ppm`

export const wallpaper_command = (binary, path) => {
  if (binary === 'xsetroot') return SETTERS.xsetroot()
  return setter_command(binary, path)
}
