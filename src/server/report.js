export const error_reporter = (label) => (error) => {
  console.error(`dominux: ${label} failed:`, error?.stack ?? error)
  return error
}
