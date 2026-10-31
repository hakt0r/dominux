// fonts — install the bundled Nerd Font faces into the user's fontconfig
// directory so a session has Powerline, box-drawing and braille glyphs without
// depending on the host's ~/.fonts.

import { readFile, writeFile, mkdir, env } from 'rt:io'
import { Command } from 'rt:process'

export const font_family = 'SauceCodePro Nerd Font Mono'

const FACES = Object.freeze([
  'SauceCodeProNerdFontMono-Regular.ttf',
  'SauceCodeProNerdFontMono-Bold.ttf',
  'SauceCodeProNerdFontMono-Italic.ttf',
  'SauceCodeProNerdFontMono-BoldItalic.ttf',
  'LICENSE.txt',
])

const the_error = (error) => error
const the_null = () => null

const data_home = () => env('XDG_DATA_HOME') || `${env('HOME') ?? '/tmp'}/.local/share`

export const font_dir = () => `${data_home()}/fonts/dominux`

const same_bytes = (left, right) => left.length === right.length && left.every((value, index) => value === right[index])

const copy_face = async (source, target) => {
  const bytes = await readFile(source).catch(the_null)
  if (bytes === null) return
  const current = await readFile(target).catch(the_error)
  if (!(current instanceof Error) && same_bytes(current, bytes)) return
  await writeFile(target, bytes)
}

const refresh_cache = (dir) =>
  new Command('fc-cache', { args: ['-f', dir] }).status().catch(the_error)

export const install_fonts = async (share) => {
  const target = font_dir()
  await mkdir(target)
  for (const face of FACES) await copy_face(`${share}/contrib/bundle/fonts/${face}`, `${target}/${face}`)
  await refresh_cache(target)
  return target
}
