// cookie — MIT-MAGIC-COOKIE-1 authority files for the DM's display. The server
// reads a root-owned file once; a login gets its own fresh user-owned copy.

import { mkdir, chmod, remove } from 'rt:io'
import { run_trimmed } from '../cli/exec.js'
import { authority_entry, cookie_file_path, hex, hostname, new_cookie, write_authority } from './xauth.js'

export const RUNTIME_ROOT = '/run/dominux'

const DIRECTORY_MODE = 0o711
const FILE_MODE = 0o600
const the_error = (error) => error

const is_missing = (error) => error?.code === 'ENOENT' || /ENOENT|no such file/i.test(error?.message ?? '')
const nonce_of = () => hex(new_cookie().subarray(0, 8))

const chown = async (uid, gid, path) => {
  const result = await run_trimmed(['chown', `${uid}:${gid}`, path])
  return result === null ? new Error(`could not give ${path} to ${uid}:${gid}`) : true
}

export const cookie_path = (display, root = RUNTIME_ROOT, options = {}) => {
  const stem = typeof options.stem === 'string' && options.stem !== '' ? options.stem : `xauthority-greeter-${display}`
  return `${root}/${stem}-${options.nonce ?? nonce_of()}`
}

const write_cookie_file = async ({ path, entry, root, write = write_authority, make = mkdir, mode = chmod }) => {
  await make(root).catch(the_error)
  await mode(root, DIRECTORY_MODE).catch(the_error)
  const written = await write(path, entry).catch(the_error)
  return written instanceof Error ? written : path
}

export const create_cookie = async ({
  display,
  root = RUNTIME_ROOT,
  host = null,
  stem = null,
  nonce = null,
  write = write_authority,
  make = mkdir,
  mode = chmod,
} = {}) => {
  const entry = authority_entry({ address: host ?? await hostname(), display, data: new_cookie() })
  const options = { ...(stem === null ? {} : { stem }), ...(nonce === null ? {} : { nonce }) }
  const path = cookie_path(display, root, options)
  return write_cookie_file({ path, entry, root, write, make, mode })
}

export const login_cookie_paths = ({ display, authDir = `${RUNTIME_ROOT}/seats/seat0/auth`, nonce = null } = {}) => {
  const suffix = nonce ?? nonce_of()
  return {
    display,
    authDir,
    nonce: suffix,
    root: cookie_file_path(authDir, 'root', suffix),
    user: cookie_file_path(authDir, 'user', suffix),
  }
}

export const create_login_cookies = async ({
  display,
  authDir = `${RUNTIME_ROOT}/seats/seat0/auth`,
  host = null,
  uid = null,
  gid = null,
  nonce = null,
  data = null,
  write = write_authority,
  make = mkdir,
  mode = chmod,
  chown: transfer = chown,
} = {}) => {
  const entry = authority_entry({ address: host ?? await hostname(), display, data: data ?? new_cookie() })
  const paths = login_cookie_paths({ display, authDir, nonce })
  const root = await write_cookie_file({ path: paths.root, entry, root: authDir, write, make, mode })
  if (root instanceof Error) return root
  const user = await write_cookie_file({ path: paths.user, entry, root: authDir, write, make, mode })
  if (user instanceof Error) return user
  if (Number.isInteger(uid) && Number.isInteger(gid)) {
    const owned = await transfer(uid, gid, paths.user).catch(the_error)
    if (owned instanceof Error) return owned
  }
  return { ...paths, entry }
}

export const remove_login_cookies = async (paths, io = {}) => {
  const remove_file = io.remove ?? remove
  const removed = []
  const errors = []
  for (const key of ['root', 'user']) {
    const path = typeof paths?.[key] === 'string' && paths[key] !== '' ? paths[key] : null
    if (path === null) continue
    const result = await Promise.resolve().then(() => remove_file(path)).catch(the_error)
    if (result instanceof Error && !is_missing(result)) errors.push(`cannot remove ${path}: ${result.message}`)
    else if (!(result instanceof Error)) removed.push(path)
  }
  return errors.length > 0 ? { ok: false, removed, errors } : { ok: true, removed, errors: [] }
}

export const rotate_login_cookies = async ({ previous = null, io = {}, ...options } = {}) => {
  if (previous !== null) {
    const cleared = await remove_login_cookies(previous, io)
    if (!cleared.ok) return new Error(cleared.errors[0])
  }
  const created = await create_login_cookies(options)
  return created instanceof Error ? created : { ...created, removed: previous === null ? [] : [previous.root, previous.user] }
}

export const give_cookie = async ({ path, uid, gid, chown: transfer = chown, mode = chmod } = {}) => {
  if (!Number.isInteger(uid) || !Number.isInteger(gid)) return new Error(`a login needs a numeric uid and gid for ${path}`)
  const owned = await transfer(uid, gid, path).catch(the_error)
  if (owned instanceof Error) return owned
  const chmodded = await mode(path, FILE_MODE).catch(the_error)
  return chmodded instanceof Error ? chmodded : path
}
