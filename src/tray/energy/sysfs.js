import { readFile, writeFile } from 'rt:io'
import { Command } from 'rt:process'

const POWER_SUPPLY_PATH = '/sys/class/power_supply'
const CPUFREQ_PATH = '/sys/devices/system/cpu/cpu0/cpufreq'
const ACPI_PATH = '/sys/firmware/acpi'

export const GOVERNOR_PATH = `${CPUFREQ_PATH}/scaling_governor`
export const GOVERNORS_PATH = `${CPUFREQ_PATH}/available_governors`
export const PROFILE_PATH = `${ACPI_PATH}/platform_profile`
export const PROFILES_PATH = `${ACPI_PATH}/platform_profile_choices`
export const THERMAL_PATH = '/sys/class/thermal/thermal_zone0/temp'

const BATTERY_SLOTS = Object.freeze(['BAT0', 'BAT1', 'BAT2', 'BAT3'])
const AC_SLOTS = Object.freeze(['AC', 'AC0', 'ADP0', 'ADP1'])
const BATTERY_FIELDS = Object.freeze([
  'capacity',
  'status',
  'power_now',
  'energy_now',
  'energy_full',
  'charge_now',
  'charge_full',
  'current_now',
  'cycle_count',
])

const supply_paths = (slot, fields) => fields.map((field) => `${POWER_SUPPLY_PATH}/${slot}/${field}`)

export const SYSTEM_PATHS = Object.freeze([
  ...BATTERY_SLOTS.flatMap((slot) => supply_paths(slot, BATTERY_FIELDS)),
  ...AC_SLOTS.map((slot) => `${POWER_SUPPLY_PATH}/${slot}/online`),
  GOVERNOR_PATH,
  GOVERNORS_PATH,
  PROFILE_PATH,
  PROFILES_PATH,
  THERMAL_PATH,
])

const as_text = (value) => (typeof value === 'string' ? value : null)
const missing = () => null

const read_text = (path) => readFile(path, { encoding: 'utf8' }).then(as_text, missing)

export const system_read = (paths = SYSTEM_PATHS) =>
  Promise.all(paths.map(read_text)).then((texts) =>
    Object.fromEntries(paths.map((path, index) => [path, texts[index]])),
  )

export const system_write = (path, text) => writeFile(path, text)

const spawned = (argv) =>
  new Command(argv[0], { args: argv.slice(1), stdin: 'null', stdout: 'null', stderr: 'null' }).spawn()

const completed = (argv) =>
  new Command(argv[0], {
    args: argv.slice(1),
    stdin: 'null',
    stdout: { encoding: 'utf-8' },
    stderr: { encoding: 'utf-8' },
  })
    .output()
    .then((result) => ({ ok: result.success, code: result.code, stdout: result.stdout, stderr: result.stderr }))

export const system_runner = (argv, options = {}) =>
  Promise.resolve().then(() => (options.spawn === true ? spawned(argv) : completed(argv)))
