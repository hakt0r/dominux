import { chmod, mkdir, remove } from 'rt:io'
import { run_trimmed } from '../cli/exec.js'
import { attempt, the_error } from '../../src/async.js'
import { authority_entry, cookie_file_path, hex, hostname, new_cookie, write_authority } from './xauth.js'
export const RUNTIME_ROOT = '/run/dominux'
const DIRECTORY_MODE = 0o711
const FILE_MODE = 0o600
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
const prepare_root = async (root, make, mode) => {
  await make(root).catch(the_error)
  await mode(root, DIRECTORY_MODE).catch(the_error)
}
const write_cookie_file = async ({ path, entry, root, write = write_authority, make = mkdir, mode = chmod }) => {
  await prepare_root(root, make, mode)
  const written = await write(path, entry).catch(the_error)
  return written instanceof Error ? written : path
}
const cookie_options = (stem, nonce) => ({
  ...(stem === null ? {} : { stem }),
  ...(nonce === null ? {} : { nonce }),
})
export const create_cookie = async (
  {
    display,
    root = RUNTIME_ROOT,
    host = null,
    stem = null,
    nonce = null,
    write = write_authority,
    make = mkdir,
    mode = chmod,
  } = {},
) => {
  const entry = authority_entry({ address: host ?? await hostname(), display, data: new_cookie() })
  const path = cookie_path(display, root, cookie_options(stem, nonce))
  return write_cookie_file({ path, entry, root, write, make, mode })
}
const login_paths = (display, authDir, nonce) => ({
  display,
  authDir,
  nonce,
  root: cookie_file_path(authDir, 'root', nonce),
  user: cookie_file_path(authDir, 'user', nonce),
})
export const login_cookie_paths = ({ display, authDir = `${RUNTIME_ROOT}/seats/seat0/auth`, nonce = null } = {}) =>
  login_paths(display, authDir, nonce ?? nonce_of())
const write_login_cookies = async (paths, entry, io) => {
  const root = await write_cookie_file({ path: paths.root, entry, root: paths.authDir, ...io })
  if (root instanceof Error) return root
  return write_cookie_file({ path: paths.user, entry, root: paths.authDir, ...io })
}
const give_owner = async (transfer, uid, gid, path) => {
  if (!Number.isInteger(uid) || !Number.isInteger(gid)) return path
  const owned = await transfer(uid, gid, path).catch(the_error)
  return owned instanceof Error ? owned : path
}
export const create_login_cookies = async (
  {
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
  } = {},
) => {
  const entry = authority_entry({ address: host ?? await hostname(), display, data: data ?? new_cookie() })
  const paths = login_cookie_paths({ display, authDir, nonce })
  const written = await write_login_cookies(paths, entry, { write, make, mode })
  if (written instanceof Error) return written
  const owned = await give_owner(transfer, uid, gid, paths.user)
  return owned instanceof Error ? owned : { ...paths, entry }
}
const cookie_files = (paths) =>
  ['root', 'user']
    .map((key) => (typeof paths?.[key] === 'string' && paths[key] !== '' ? paths[key] : null))
    .filter((path) => path !== null)
const remove_one = async (path, remove_file) => {
  const result = await attempt(() => remove_file(path))
  if (result instanceof Error) return is_missing(result) ? null : `cannot remove ${path}: ${result.message}`
  return { removed: path }
}
const collect_removals = async (paths, remove_file) => {
  const removed = []
  const errors = []
  for (const path of cookie_files(paths)) {
    const outcome = await remove_one(path, remove_file)
    if (typeof outcome === 'string') errors.push(outcome)
    else if (outcome !== null) removed.push(outcome.removed)
  }
  return { removed, errors }
}
export const remove_login_cookies = async (paths, io = {}) => {
  const { removed, errors } = await collect_removals(paths, io.remove ?? remove)
  return errors.length > 0 ? { ok: false, removed, errors } : { ok: true, removed, errors: [] }
}
export const rotate_login_cookies = async ({ previous = null, io = {}, ...options } = {}) => {
  if (previous !== null) {
    const cleared = await remove_login_cookies(previous, io)
    if (!cleared.ok) return new Error(cleared.errors[0])
  }
  const created = await create_login_cookies(options)
  return created instanceof Error
    ? created
    : { ...created, removed: previous === null ? [] : [previous.root, previous.user] }
}
const numeric_account = (uid, gid) => Number.isInteger(uid) && Number.isInteger(gid)
export const give_cookie = async ({ path, uid, gid, chown: transfer = chown, mode = chmod } = {}) => {
  if (!numeric_account(uid, gid)) return new Error(`a login needs a numeric uid and gid for ${path}`)
  const owned = await transfer(uid, gid, path).catch(the_error)
  if (owned instanceof Error) return owned
  const chmodded = await mode(path, FILE_MODE).catch(the_error)
  return chmodded instanceof Error ? chmodded : path
}
