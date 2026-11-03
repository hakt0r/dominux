const SECONDS_PER_MINUTE = 60
const MINUTES_PER_HOUR = 60
const WATT_DECIMALS = 1
const WH_DECIMALS = 1
const VOLT_DECIMALS = 2
const AMP_DECIMALS = 2
const CELSIUS_DECIMALS = 1

const finite = (value) => typeof value === 'number' && Number.isFinite(value)

export const duration_text = (seconds) => {
  if (!finite(seconds) || seconds <= 0) return ''
  const minutes = Math.max(1, Math.round(seconds / SECONDS_PER_MINUTE))
  const hours = Math.floor(minutes / MINUTES_PER_HOUR)
  const rest = minutes % MINUTES_PER_HOUR
  if (hours === 0) return `${rest}m`
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

export const percent_text = (percent) => (finite(percent) ? `${Math.round(percent)}%` : '')

export const watts_text = (watts) => (finite(watts) ? `${watts.toFixed(WATT_DECIMALS)} W` : '')

export const energy_text = (watt_hours) => (finite(watt_hours) ? `${watt_hours.toFixed(WH_DECIMALS)} Wh` : '')

export const volts_text = (volts) => (finite(volts) ? `${volts.toFixed(VOLT_DECIMALS)} V` : '')

export const amps_text = (amps) => (finite(amps) ? `${amps.toFixed(AMP_DECIMALS)} A` : '')

export const celsius_text = (celsius) => (finite(celsius) ? `${celsius.toFixed(CELSIUS_DECIMALS)} C` : '')

export const label_of = (name) => {
  const words = String(name ?? '').replace(/[-_]/g, ' ').trim()
  if (words === '') return ''
  return words.charAt(0).toUpperCase() + words.slice(1)
}
