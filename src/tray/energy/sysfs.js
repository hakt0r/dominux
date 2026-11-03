// Read-only sysfs fallbacks for values UPower and PowerProfiles do not expose.
import { readFile } from 'rt:io'

export const PLATFORM_PROFILE_PATH = '/sys/firmware/acpi/platform_profile'
export const PLATFORM_PROFILE_CHOICES_PATH = '/sys/firmware/acpi/platform_profile_choices'
export const CHARGE_THRESHOLD_FILE = 'charge_control_end_threshold'

const FULL_PERCENT = 100

const as_text = (value) => (typeof value === 'string' ? value.trim() : null)
const missing = () => null

const read_text = (path) => readFile(path, { encoding: 'utf8' }).then(as_text, missing)

const words = (text) => String(text ?? '').split(/\s+/).filter((word) => word !== '')

export const read_platform_profile = async (read = read_text) => {
  const current = await read(PLATFORM_PROFILE_PATH)
  const choices = await read(PLATFORM_PROFILE_CHOICES_PATH)
  if (current === null && choices === null) return null
  return { current: current ?? '', choices: words(choices) }
}

export const read_charge_threshold = async (native_path, read = read_text) => {
  if (typeof native_path !== 'string' || native_path === '') return null
  const text = await read(`${native_path}/${CHARGE_THRESHOLD_FILE}`)
  if (text === null) return null
  const value = Number.parseFloat(text)
  return Number.isFinite(value) && value >= 0 && value <= FULL_PERCENT ? value : null
}
