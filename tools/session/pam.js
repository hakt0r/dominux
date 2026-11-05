// pam — open the PAM session that owns this process and close it on exit.

import { env } from 'rt:io'

const the_error = (error) => error
const the_null = () => null
const as_false = () => false

const DEFAULT_SERVICE = 'dominux'

// pam_systemd's copies would replace the session's private runtime and display.
const SESSION_OWNED = new Set(['DISPLAY', 'XDG_RUNTIME_DIR', 'XDG_SEAT', 'XDG_SESSION_TYPE', 'XDG_VTNR'])

const load_auth = () => import('rt:auth').catch(the_null)
const field = (key) => env(key) ?? ''

export const pam_env = (pairs) =>
  Object.fromEntries((Array.isArray(pairs) ? pairs : []).filter(([key]) => !SESSION_OWNED.has(key)))

export const merge_pam_env = (child_env, pairs) => ({
  ...child_env,
  set: { ...child_env.set, ...pam_env(pairs) },
})

export const close_session = (session) => {
  if (session.auth === null || session.id === null) return Promise.resolve(null)
  return Promise.resolve()
    .then(() => session.auth.closeSession(session.id))
    .then((result) => {
      if (result?.ok === false) console.error(`dominux: PAM session close failed: ${result.message}`)
      return result
    })
    .catch((error) => {
      console.error(`dominux: PAM session close failed: ${error.message}`)
      return error
    })
}

export const open_session = async (display, overrides = {}) => {
  const configured = overrides.service ?? field('DOMINUX_PAM_SERVICE')
  const service = configured !== '' ? configured : overrides.user === undefined ? '' : DEFAULT_SERVICE
  if (service === '') return { auth: null, id: null, env: [] }
  const auth = await load_auth()
  if (auth === null) return { auth: null, id: null, env: [] }
  const usable = await Promise.resolve().then(() => auth.available()).catch(as_false)
  if (usable !== true) return { auth: null, id: null, env: [] }
  const user = overrides.user ?? field('DOMINUX_PAM_USER')
  if (user === '') {
    console.error('dominux: DOMINUX_PAM_SERVICE is set without DOMINUX_PAM_USER; no PAM session')
    return { auth: null, id: null, env: [] }
  }
  const opened = await Promise.resolve().then(() => auth.openSession({
    user,
    service,
    tty: overrides.tty ?? field('DOMINUX_PAM_TTY'),
    display: `:${display}`,
  })).catch(the_error)
  if (opened instanceof Error || opened?.ok !== true) {
    const message = opened instanceof Error ? opened.message : opened?.message ?? opened?.name ?? 'unknown error'
    console.error(`dominux: PAM session not opened: ${message}`)
    return { auth: null, id: null, env: [] }
  }
  return { auth, id: opened.id, env: Array.isArray(opened.env) ? opened.env : [] }
}
