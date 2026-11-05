// cookie — one MIT-MAGIC-COOKIE-1 authority file for the DM's display, created
// for root and handed to the user who logs in.

import { mkdir, chmod } from 'rt:io'
import { run_trimmed } from '../cli/exec.js'
import { authority_entry, hex, hostname, new_cookie, write_authority } from './xauth.js'

export const RUNTIME_ROOT = '/run/dominux'

const DIRECTORY_MODE = 0o711
const FILE_MODE = 0o600
const the_error = (error) => error

const chown = async (uid, gid, path) => {
  const result = await run_trimmed(['chown', `${uid}:${gid}`, path])
  return result === null ? new Error(`could not give ${path} to ${uid}:${gid}`) : true
}

export const cookie_path = (display, root = RUNTIME_ROOT) =>
  `${root}/xauthority-greeter-${display}-${hex(new_cookie().subarray(0, 8))}`

export const create_cookie = async ({ display, root = RUNTIME_ROOT, host = null, write = write_authority, make = mkdir, mode = chmod } = {}) => {
  await make(root).catch(the_error)
  await mode(root, DIRECTORY_MODE).catch(the_error)
  const entry = authority_entry({ address: host ?? await hostname(), display, data: new_cookie() })
  const path = cookie_path(display, root)
  const written = await write(path, entry).catch(the_error)
  return written instanceof Error ? written : path
}

export const give_cookie = async ({ path, uid, gid, chown: transfer = chown, mode = chmod } = {}) => {
  if (!Number.isInteger(uid) || !Number.isInteger(gid)) return new Error(`a login needs a numeric uid and gid for ${path}`)
  const owned = await transfer(uid, gid, path).catch(the_error)
  if (owned instanceof Error) return owned
  const chmodded = await mode(path, FILE_MODE).catch(the_error)
  return chmodded instanceof Error ? chmodded : path
}
