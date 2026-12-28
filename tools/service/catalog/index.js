import { audio } from './audio.js'
import { bluetooth } from './bluetooth.js'
import { dbus, dbus_system } from './dbus.js'
import { mesh } from './mesh.js'
import { notify } from './notify.js'
import { portal } from './portal.js'
import { secrets } from './secrets.js'
import { apps, bar, dpi, launcher, server, theme, update, wallpaper, wm } from './session.js'
import { sni } from './sni.js'
import { wayland } from './wayland.js'

export const CATALOG = Object.freeze([
  server,
  dbus,
  dbus_system,
  audio,
  bluetooth,
  notify,
  sni,
  portal,
  secrets,
  mesh,
  wayland,
  wm,
  bar,
  launcher,
  theme,
  wallpaper,
  dpi,
  apps,
  update,
])

export const BY_NAME = Object.freeze(Object.fromEntries(CATALOG.map((entry) => [entry.name, entry])))

export const PROVIDES = Object.freeze(
  CATALOG.reduce((index, entry) => {
    for (const tag of entry.provides ?? []) index[tag] = entry.name
    return index
  }, {}),
)

export const definition_for = (name) => BY_NAME[name] ?? null

export const catalog_names = () => [...CATALOG.map((entry) => entry.name)]
