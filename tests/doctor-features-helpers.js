import { assert, test } from 'test:runner'
import { chmod, mkdir, remove, writeFile } from 'rt:io'
import { CATALOG } from '../tools/service/catalog/index.js'
import { encode_token } from '../src/mesh/config.js'
import {
  audio_a2dp_check,
  audio_backend_check,
  audio_service_check,
  bluetooth_audio_check,
  bluetooth_m6_check,
  legacy_deps_check,
  mesh_policy_check,
  seat_auth_check,
  seat_config_check,
  seat_devices_check,
  seat_leases_check,
  seat_logind_check,
  tray_services_check,
  vendor_rung_check,
  wayland_host_check,
  wayland_policy_check,
  x11_bind_check,
} from '../tools/cli/doctor.js'

export let serial = 0
export const roots = []
export const encoder = new TextEncoder()

export const temp_root = async () => {
  const root = `/tmp/dominux-doctor-features-${Date.now()}-${serial++}`
  await mkdir(root)
  roots.push(root)
  return root
}

export const cleanup = async () => {
  for (const root of roots.splice(0)) await remove(root, { recursive: true }).catch(() => {})
}

export const touch = (path, text = 'x') => writeFile(path, encoder.encode(text))
export const STRONG = encode_token(Uint8Array.from({ length: 32 }, (_, index) => index + 1))
export const WEAK = encode_token(new Uint8Array(32))
