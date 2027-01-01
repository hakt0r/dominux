import { readFile } from 'rt:io'
import { noop, the_error, the_null } from '../async.js'
import { load_shim } from './shim.js'
const DISPLAY_SPAN = 64, encoder = new TextEncoder()
export const encode_display = (display) => {
  if (!Number.isInteger(display) || display < 0) throw new Error(`dominux: bad display number: ${display}`)
  return encoder.encode(`${display}\n`)
}
const pid_is_live = async (pid) =>
  Number.isInteger(pid) && pid > 0 && (await readFile(`/proc/${pid}/cmdline`).catch(the_null)) !== null
const display_in_use = async (display) => {
  const lock = await readFile(`/tmp/.X${display}-lock`, { encoding: 'utf8' }).catch(the_null)
  if (lock === null) return false
  return pid_is_live(Number.parseInt(lock.trim(), 10))
}
export const choose_display = async (start, in_use = display_in_use, span = DISPLAY_SPAN) => {
  for (let display = start; display < start + span; display++) if (!(await in_use(display))) return display
  throw new Error(`dominux: no free display between :${start} and :${start + span - 1}`)
}
const write_all = async (shim, fd, bytes) => {
  let offset = 0
  while (offset < bytes.length) {
    const chunk = bytes.subarray(offset)
    const block = await Promise.resolve().then(() => shim.alloc(Math.max(1, chunk.length))).catch(the_error)
    if (block instanceof Error) throw block
    try {
      await shim.write_bytes(block, chunk)
      const result = await Promise.resolve().then(() => shim.write(fd, block, chunk.length))
      if (result instanceof Error) throw result
      const written = Number(result)
      if (!(written > 0)) throw new Error(`dominux: displayfd write failed with ${written}`)
      offset += written
    } finally {
      await Promise.resolve().then(() => shim.free(block)).catch(noop)
    }
  }
}
export const write_displayfd = async (fd, bytes, loader = load_shim) => {
  const shim = await Promise.resolve().then(() => loader()).catch(the_error)
  if (shim instanceof Error) throw shim
  try {
    await write_all(shim, fd, bytes)
  } finally {
    await Promise.resolve().then(() => shim.close(fd)).catch(noop)
  }
}
export const report_displayfd = async (config, display, write = write_displayfd) => {
  if (config.displayfd === null) return false
  await write(config.displayfd, encode_display(display))
  return true
}
