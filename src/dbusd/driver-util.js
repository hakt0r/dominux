import { ERROR_NAMES } from './errors.js'
export const expect_signature = (server, conn, message, signature) => {
  if (message.signature === signature) return true
  server.error(conn, message, ERROR_NAMES.InvalidArgs, `Invalid arguments for ${message.fields.member}`)
  return false
}
export const check_name = (server, conn, message, name, validator) => {
  const error = validator(name)
  if (!(error instanceof Error)) return true
  server.error(conn, message, ERROR_NAMES.InvalidArgs, error.message)
  return false
}
export const lookup_name = (server, conn, message, validator, signature = 's') => {
  if (!expect_signature(server, conn, message, signature)) return null
  const [name] = message.body
  return check_name(server, conn, message, name, validator) ? name : null
}
