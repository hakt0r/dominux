// fonts — install the bundled Nerd Font faces and make them the desktop's
// monospace default, so a session has Powerline, box-drawing and braille glyphs
// without depending on the host's ~/.fonts.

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

const MARKER = 'dominux session font default'
const FONT_CONF = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<!-- ${MARKER} -->
<fontconfig>
  <alias binding="strong">
    <family>monospace</family>
    <prefer><family>${font_family}</family></prefer>
  </alias>
  <match target="pattern">
    <test name="family"><string>monospace</string></test>
    <edit name="family" mode="assign" binding="strong"><string>${font_family}</string></edit>
  </match>
</fontconfig>
`
const GTK_SETTINGS = `# ${MARKER}
[Settings]
gtk-font-name=${font_family} 10
gtk-monospace-font-name=${font_family} 10
`

const the_error = (error) => error
const the_null = () => null

const data_home = () => env('XDG_DATA_HOME') || `${env('HOME') ?? '/tmp'}/.local/share`
const config_home = () => env('XDG_CONFIG_HOME') || `${env('HOME') ?? '/tmp'}/.config`

export const font_dir = () => `${data_home()}/fonts/dominux`
export const conf_dir = () => `${config_home()}/fontconfig/conf.d`
export const conf_path = () => `${conf_dir()}/60-dominux-fonts.conf`
export const gtk_path = () => `${config_home()}/gtk-3.0/settings.ini`

const same_bytes = (left, right) => left.length === right.length && left.every((value, index) => value === right[index])

const write_if_changed = async (path, text) => {
  const current = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (current === text) return false
  await writeFile(path, text)
  return true
}

const dirname = (path) => path.replace(/\/[^/]*$/, '')

const copy_face = async (source, target) => {
  const bytes = await readFile(source).catch(the_null)
  if (bytes === null) return false
  const current = await readFile(target).catch(the_error)
  if (!(current instanceof Error) && same_bytes(current, bytes)) return false
  await writeFile(target, bytes)
  return true
}

const default_refresh = (dir) => new Command('fc-cache', { args: ['-f', dir] }).status().catch(the_error)

const install_config = async (paths) => {
  await mkdir(dirname(paths.conf))
  const conf = await write_if_changed(paths.conf, FONT_CONF)
  await mkdir(dirname(paths.gtk))
  const settings = await readFile(paths.gtk, { encoding: 'utf8' }).catch(the_null)
  const gtk = settings === null || settings.includes(MARKER)
    ? await write_if_changed(paths.gtk, GTK_SETTINGS)
    : false
  return conf || gtk
}

const copy_faces = async (share, target) => {
  let changed = false
  for (const face of FACES) {
    if (await copy_face(`${share}/contrib/bundle/fonts/${face}`, `${target}/${face}`)) changed = true
  }
  return changed
}

export const install_fonts = async (share, options = {}) => {
  const target = options.target ?? font_dir()
  const refresh = options.refresh ?? default_refresh
  const config = options.config ?? { conf: conf_path(), gtk: gtk_path() }
  await mkdir(target)
  const faces_changed = await copy_faces(share, target)
  const config_changed = await install_config(config)
  if (faces_changed || config_changed) await refresh(target)
  return target
}
