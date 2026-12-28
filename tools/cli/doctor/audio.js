import { env } from 'rt:io'
import { CATALOG } from '../../service/catalog/index.js'
import {
  config_path as audio_config_path,
  default_config as default_audio_config,
  parse_config as parse_audio_config,
} from '../../../src/audio/config.js'
import { endpoint_path } from '../../../src/audio/bt_policy.js'
import { load_config as load_bt_config } from '../../../src/bt/config.js'
import {
  AUDIO_DEVICE,
  AUDIO_LIB,
  BT_LIB,
  can,
  env_reader,
  exists,
  list_names,
  native_present,
  read_json_file,
  row,
  system_bus_present,
  text_of,
} from './common.js'
import { list_of } from '../layout.js'
import { run_text } from '../exec.js'
const audio_config_of = async (options = {}) => {
  if (options.config !== undefined && options.config !== null) {
    const value = typeof options.config === 'object' && 'ok' in options.config
      ? options.config
      : parse_audio_config(JSON.stringify(options.config))
    return { ...value, missing: false }
  }
  return audio_config_from_path(options)
}
const audio_config_from_path = async (options) => {
  const path = options.config_path ?? audio_config_path({ XDG_CONFIG_HOME: env('XDG_CONFIG_HOME'), HOME: env('HOME') })
  if (path instanceof Error) return { ok: false, errors: [path.message], missing: false }
  const loaded = await read_json_file(path)
  if (!loaded.ok) return { ok: false, errors: [`invalid ${path}: ${loaded.error}`], missing: false }
  if (loaded.missing) return { ok: true, config: default_audio_config(), missing: true }
  return { ...parse_audio_config(JSON.stringify(loaded.value)), missing: false }
}
const audio_config_result = async (options, name, invalidHint) => {
  const loaded = await audio_config_of(options)
  if (!loaded.ok) {
    return { error: row(name, false, (loaded.errors ?? ['invalid audio config']).join('; '), invalidHint) }
  }
  return { config: loaded.config }
}
const audio_engine = (read) =>
  ['fake', 'none', 'off', '0', 'false'].includes(String(read('DOMINUX_AUDIO_ENGINE') ?? '').trim().toLowerCase())
    ? 'fake'
    : 'native'
const alsa_available = async (sys_libs) => {
  if (typeof sys_libs === 'boolean') return sys_libs
  const listing = Array.isArray(sys_libs)
    ? sys_libs.map((entry) => String(entry)).join('\n')
    : (await run_text(['ldconfig', '-p'])) ?? ''
  return listing.includes('libasound.so.2')
}
const kernel_sound_present = async (given) => {
  if (typeof given === 'boolean') return given
  for (const root of ['/sys/class/sound', '/proc/asound']) if (await exists(root)) return true
  return false
}
const audio_device_state = async (options) => {
  if (typeof options.device_state === 'string') return options.device_state
  const path = options.device ?? AUDIO_DEVICE
  if (!await exists(path)) return 'missing'
  return await can('-r', path) ? 'ok' : 'denied'
}
const backend_detail = ({ engine, lib, alsa, kernel, device }) =>
  `engine=${engine}; lib=${lib ? 'present' : 'missing'}; alsa=${
    alsa ? 'present' : 'missing (null backend)'
  }; kernel-sound=${kernel ? 'present' : 'missing'}; devices=${device}`
export const audio_backend_check = async (options = {}) => {
  const read = env_reader(options.environment), engine = text_of(options.engine) ?? audio_engine(read)
  const lib = await native_present(options.dir ?? null, AUDIO_LIB, options.lib_present)
  const alsa = await alsa_available(options.sys_libs ?? null)
  const kernel = await kernel_sound_present(options.kernel_sound)
  const device = await audio_device_state(options), ok = device !== 'denied'
  const detail = ok
    ? backend_detail({ engine, lib, alsa, kernel, device })
    : `${options.device ?? AUDIO_DEVICE} unreadable`
  const hint = device === 'denied' ? 'add the user to the audio group or log in at the seat' : null
  return row('audio-backend', ok, detail, hint)
}
const audio_catalog_issues = (catalog) => {
  const entry = (catalog ?? CATALOG).find((item) => item?.name === 'audio') ?? null, issues = []
  if (entry === null || entry.exec?.builtin !== 'audio') issues.push('audio catalog builtin worker missing')
  const sockets = (entry?.sockets ?? []).map((socket) => socket.name)
  if (!sockets.includes('pulse') || !sockets.includes('pipewire')) issues.push('pulse/pipewire sockets not declared')
  return issues
}
const audio_service_detail = ({ loaded, config, names, bus }) =>
  `builtin worker; config=${loaded.missing ? 'defaults' : 'audio.json'}; protocols=${
    names.join('+') || 'none'
  }; ${config.sample_rate}Hz/${config.latency_preset}; bluez-bus=${bus ? 'present' : 'absent (degrades)'}`
export const audio_service_check = async (options = {}) => {
  const issues = audio_catalog_issues(options.catalog)
  const loaded = await audio_config_of(options)
  if (!loaded.ok) issues.push(...(loaded.errors ?? ['invalid audio config']))
  const config = loaded.ok ? loaded.config : default_audio_config()
  const names = ['pulse', 'pipewire'].filter((name) => (config.protocols ?? {})[name] !== false)
  const bus = await system_bus_present(options.system_bus), ok = issues.length === 0
  const detail = ok ? audio_service_detail({ loaded, config, names, bus }) : issues.join('; ')
  return row('audio-service', ok, detail, ok ? null : 'fix audio.json or the audio catalog entry')
}
const endpoints_detail = (enabled) => enabled ? `${endpoint_path('source')},${endpoint_path('sink')}` : 'none'
export const audio_a2dp_check = async (options = {}) => {
  const { error, config } = await audio_config_result(options, 'audio-a2dp', 'fix audio.json')
  if (error !== undefined) return error
  const bus = await system_bus_present(options.system_bus), enabled = config.bt_a2dp !== false
  return row(
    'audio-a2dp',
    true,
    `bt_a2dp=${enabled ? 'on' : 'off'}; endpoints=${endpoints_detail(enabled)}; default-routing=${
      config.bt_prefer_default ? 'prefer' : 'off'
    }; bluez-bus=${bus ? 'present' : 'absent (degrades)'}`,
  )
}
const bluetooth_config = (options) => {
  const read = env_reader(options.environment)
  return load_bt_config({
    env: {
      DOMINUX_BT_HFP: read('DOMINUX_BT_HFP') ?? '',
      DOMINUX_BT_OBEX: read('DOMINUX_BT_OBEX') ?? '',
      DOMINUX_BT_PAN: read('DOMINUX_BT_PAN') ?? '',
    },
  })
}
const bluetooth_catalog_issues = (catalog) => {
  const entry = (catalog ?? CATALOG).find((item) => item?.name === 'bluetooth') ?? null, issues = []
  if (entry === null || entry.exec?.builtin !== 'bluetooth') issues.push('bluetooth catalog builtin worker missing')
  if (entry !== null && entry.scope !== 'system') issues.push('bluetooth must resolve in system scope')
  return issues
}
const bluetooth_detail = ({ config, bus, count, native, vhci }) => {
  const opt = (name, on) => `${name}=${on ? 'on' : 'off'}`
  return `GATT+ProfileManager+LEAdvertising on; ${opt('HFP', config.enable_hfp)} ${opt('OBEX', config.enable_obex)} ${
    opt('PAN', config.enable_pan)
  }; bluez-bus=${bus ? 'present' : 'absent'}; adapters=${count}; mgmt=${
    native ? 'native' : 'missing (degraded)'
  }; vhci=${vhci ? 'present' : 'absent'}`
}
export const bluetooth_m6_check = async (options = {}) => {
  const config = bluetooth_config(options)
  const issues = bluetooth_catalog_issues(options.catalog)
  const count = list_names(await list_of(options.device_dir ?? '/sys/class/bluetooth'), /^hci\d+$/).length
  const bus = await system_bus_present(options.system_bus)
  const native = await native_present(options.dir ?? null, BT_LIB, options.lib_present)
  const vhci = await exists(options.vhci ?? '/dev/vhci')
  const ok = issues.length === 0
  const detail = ok ? bluetooth_detail({ config, bus, count, native, vhci }) : issues.join('; ')
  return row('bluetooth-m6', ok, detail, ok ? null : 'check tools/service/catalog/bluetooth.js')
}
export const bluetooth_audio_check = async (options = {}) => {
  const { error, config } = await audio_config_result(options, 'bluetooth-audio', 'fix audio.json')
  if (error !== undefined) return error
  const bus = await system_bus_present(options.system_bus), enabled = config.bt_a2dp !== false
  return row(
    'bluetooth-audio',
    true,
    `bluez-bus=${bus ? 'present' : 'absent (degrades)'}; a2dp=${enabled ? 'on' : 'off'}; endpoints=${
      endpoints_detail(enabled)
    }; routing=${config.bt_prefer_default ? 'prefer' : 'off'}`,
  )
}
