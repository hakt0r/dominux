export const range_error = (value, min, max, name, prefix = 'bt') =>
  Number.isInteger(value) && value >= min && value <= max ? null : new Error(`${prefix}: ${name} out of range`)
export const require_range = (value, min, max, name, prefix = 'bt') => {
  const failure = range_error(value, min, max, name, prefix)
  if (failure instanceof Error) throw new RangeError(failure.message)
  return value
}
