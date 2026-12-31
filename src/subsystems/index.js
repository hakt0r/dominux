import { run_audio } from './audio/index.js'
import { run_bluetooth } from './bluetooth/index.js'
import { run_dbus } from './dbus/index.js'
import { run_mesh } from './mesh/index.js'
import { run_notify } from './notify/index.js'
import { run_portal } from './portal/index.js'
import { run_sni } from './sni/index.js'
export const WORKERS = Object.freeze({
  dbus: run_dbus,
  audio: run_audio,
  bluetooth: run_bluetooth,
  notify: run_notify,
  portal: run_portal,
  sni: run_sni,
  mesh: run_mesh,
})
export const WORKER_NAMES = Object.freeze(Object.keys(WORKERS))
