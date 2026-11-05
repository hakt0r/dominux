// stage — write text beside its destination before an atomic rename.
//
// A root install must not stage through a predictable path: a name another local
// user can guess is a name they can pre-create as a symlink, and a root write
// would follow it. A sibling of the destination lives in a root-owned directory,
// so only root can plant anything there.

import { chmod, remove, rename, writeFile } from 'rt:io'

const the_error = (error) => error
const MODE = 0o644

export const random_name = () => {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
}

export const stage_text = async (path, text) => {
  const temporary = `${path}.dominux-${random_name()}`
  const written = await writeFile(temporary, text).then(() => true, the_error)
  if (written !== true) return written
  await chmod(temporary, MODE).catch(the_error)
  const moved = await rename(temporary, path).then(() => true, the_error)
  if (moved === true) return path
  await remove(temporary).catch(the_error)
  return moved
}
