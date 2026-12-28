import { noop, the_error, the_null } from '../async.js'
import { load_shim } from '../backend/shim.js'
export const copy_buffer_bytes = async (commands, buffer, width, height) => {
  if (typeof commands?.buffer_copy !== 'function') return null
  const shim = await load_shim().catch(the_null)
  if (shim === null) return null
  const stride = width * 4
  const size = stride * height
  const pointer = await shim.alloc(size).catch(the_null)
  if (pointer === null) return null
  const copied = await Promise.resolve(commands.buffer_copy(buffer, pointer, stride)).catch(the_error)
  const bytes = copied === 0 ? await shim.read_bytes(pointer, size).catch(the_null) : null
  await shim.free(pointer).catch(noop)
  return bytes
}
