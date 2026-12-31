// pam_systemd's copies would replace the session's runtime directory and display.
import { env } from 'rt:io'
import { as_false, attempt, the_null } from '../../src/async.js'
const DEFAULT_SERVICE = 'dominux'

const SESSION_OWNED = new Set([
  'DISPLAY',
  'XDG_RUNTIME_DIR',
  'XDG_SEAT',
  'XDG_SESSION_TYPE',
  'XDG_VTNR',
  'DBUS_SESSION_BUS_ADDRESS',
])
const load_auth = () => import('rt:auth').catch(the_null)
const field = (key) => env(key) ?? ''
export const pam_env = (pairs) =>
  Object.fromEntries((Array.isArray(pairs) ? pairs : []).filter(([key]) => !SESSION_OWNED.has(key)))
export const merge_pam_env = (child_env, pairs) => ({ ...child_env, set: { ...child_env.set, ...pam_env(pairs) } })
const report_close_error = (error) => {
  console.error(`dominux: PAM session close failed: ${error.message}`)
  return error
}
export const close_session = (session) => {
  if (session.auth === null || session.id === null) return Promise.resolve(null)
  return Promise.resolve()
    .then(() => session.auth.closeSession(session.id))
    .then((result) => {
      if (result?.ok === false) console.error(`dominux: PAM session close failed: ${result.message}`)
      return result
    })
    .catch(report_close_error)
}
export const empty_session = () => ({ auth: null, id: null, env: [] })
const service_for = (overrides) => {
  const configured = overrides.service ?? field('DOMINUX_PAM_SERVICE')
  return configured !== '' ? configured : overrides.user === undefined ? '' : DEFAULT_SERVICE
}
const open_error = (opened) =>
  opened instanceof Error ? opened.message : opened?.message ?? opened?.name ?? 'unknown error'
const open_pam = async (auth, display, overrides, service) => {
  const user = overrides.user ?? field('DOMINUX_PAM_USER')
  if (user === '') {
    console.error('dominux: DOMINUX_PAM_SERVICE is set without DOMINUX_PAM_USER; no PAM session')
    return empty_session()
  }
  const opened = await attempt(() =>
    auth.openSession({ user, service, tty: overrides.tty ?? field('DOMINUX_PAM_TTY'), display: `:${display}` })
  )
  if (opened instanceof Error || opened?.ok !== true) {
    console.error(`dominux: PAM session not opened: ${open_error(opened)}`)
    return empty_session()
  }
  return { auth, id: opened.id, env: Array.isArray(opened.env) ? opened.env : [] }
}
export const open_session = async (display, overrides = {}) => {
  if (overrides.child === true) return empty_session()
  const service = service_for(overrides)
  if (service === '') return empty_session()
  const auth = await load_auth()
  if (auth === null) return empty_session()
  const usable = await Promise.resolve().then(() => auth.available()).catch(as_false)
  if (usable !== true) return empty_session()
  return open_pam(auth, display, overrides, service)
}
