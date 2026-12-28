const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const fixed = (value, digits, unit) => finite(value) ? `${value.toFixed(digits)} ${unit}` : ''
export const duration_text = (seconds) => {
  if (!finite(seconds) || seconds <= 0) return ''
  const minutes = Math.max(1, Math.round(seconds / 60))
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return hours === 0 ? `${rest}m` : rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}
export const percent_text = (percent) => finite(percent) ? `${Math.round(percent)}%` : ''
export const watts_text = (watts) => fixed(watts, 1, 'W')
export const energy_text = (watt_hours) => fixed(watt_hours, 1, 'Wh')
export const volts_text = (volts) => fixed(volts, 2, 'V')
export const amps_text = (amps) => fixed(amps, 2, 'A')
export const celsius_text = (celsius) => fixed(celsius, 1, 'C')
export const label_of = (name) => {
  const words = String(name ?? '').replace(/[-_]/g, ' ').trim()
  return words === '' ? '' : words.charAt(0).toUpperCase() + words.slice(1)
}
