export const fail = (errors, extra = {}) => ({
  ok: false,
  errors: Array.isArray(errors) ? errors : [String(errors)],
  ...extra,
})
