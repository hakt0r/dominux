export const SECRET_SERVICE = 'org.freedesktop.secrets'
export const SECRET_BACKEND_INTERFACE = 'org.freedesktop.impl.portal.Secret'
export const SECRET_BACKEND_PATH = '/org/freedesktop/portal/desktop'
// RetrieveSecret can sit behind gnome-keyring's unlock prompt, so the cap must cover a human typing a password.
export const SECRET_TIMEOUT_MS = 120_000
const body_of = (result) => {
  if (Array.isArray(result)) return result
  return Array.isArray(result?.body) ? result.body : null
}
export const retrieve_secret = async (bus, { request, app_id = '', fd, options }) => {
  const call = typeof bus.call_with_fds === 'function' ? bus.call_with_fds : bus.call
  const result = await call.call(bus, {
    destination: SECRET_SERVICE,
    path: SECRET_BACKEND_PATH,
    interface: SECRET_BACKEND_INTERFACE,
    member: 'RetrieveSecret',
    signature: 'osha{sv}',
    body: [request, app_id, 0, options instanceof Map ? options : new Map()],
    fds: [fd],
    timeout: SECRET_TIMEOUT_MS,
  })
  const body = body_of(result)
  if (body === null) return { response: 2, results: new Map(), returned_fds: [] }
  return {
    response: Number.isInteger(body[0]) ? body[0] : 2,
    results: body[1] instanceof Map ? body[1] : new Map(),
    returned_fds: Array.isArray(result?.fds) ? result.fds : [],
  }
}
