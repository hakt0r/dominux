// control — one line over a unix socket, so `dominux launcher` can ask a
// resident launcher to show or hide itself. The client is fire-and-forget: a
// refused connect simply means no resident launcher, and the caller cold-starts.

import { mkdir, remove } from 'rt:io'
import { readMemory, writeMemory } from 'rt:ffi'
import { load_shim } from '../backend/shim.js'

const LINE_BYTES = 64
const SOCKET_MODE = 0o600
const the_null = () => null
const the_noop = () => {}

const decode = (bytes) => new TextDecoder().decode(bytes).split('\n')[0].trim()

const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

const deps_of = ({ shim_of = load_shim, read = readMemory, write = writeMemory } = {}) => ({ shim_of, read, write })

export const send_command = async (path, command, options = {}) => {
  const { shim_of, write } = deps_of(options)
  const shim = await shim_of().catch(the_null)
  if (shim === null) return false
  const fd = await shim.connect_unix(path).catch(() => -1)
  if (fd < 0) return false
  const bytes = new TextEncoder().encode(`${command}\n`)
  const buffer = await shim.alloc(bytes.length).catch(the_null)
  if (buffer === null) {
    await shim.close(fd).catch(the_noop)
    return false
  }
  await write(buffer, bytes).catch(the_noop)
  const sent = await shim.send(fd, buffer, bytes.length).catch(() => -1)
  await shim.free(buffer).catch(the_noop)
  await shim.close(fd).catch(the_noop)
  return sent === bytes.length
}

export const open_control = async (path, options = {}) => {
  const { shim_of, read } = deps_of(options)
  await mkdir(dirname(path)).catch(the_noop)
  const shim = await shim_of()
  const fd = await shim.socket_unix()
  if (fd < 0) return null
  if ((await shim.bind_unix(fd, path, SOCKET_MODE)) < 0 || (await shim.listen(fd, 8)) < 0) {
    await shim.close(fd).catch(the_noop)
    return null
  }
  const buffer = await shim.alloc(LINE_BYTES)

  const take = async () => {
    const client = await shim.accept(fd)
    if (client < 0) return null
    const got = await shim.recv(client, buffer, LINE_BYTES).catch(() => 0)
    await shim.close(client).catch(the_noop)
    return got > 0 ? decode(await read(buffer, got)) : null
  }

  const close = async () => {
    await shim.close(fd).catch(the_noop)
    await shim.free(buffer).catch(the_noop)
    await remove(path).catch(the_noop)
  }

  return { read: take, close }
}
