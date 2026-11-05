// displayfd — choose a display number and report it to an xdm-style parent.

import { dlopen, writeMemory } from 'rt:ffi'
import { readFile } from 'rt:io'

const LIBC = 'libc.so.6'
const DISPLAY_SPAN = 64
const encoder = new TextEncoder()

const as_null = () => null
const noop = () => {}

export const encode_display = (display) => {
  if (!Number.isInteger(display) || display < 0) throw new Error(`dominux: bad display number: ${display}`)
  return encoder.encode(`${display}\n`)
}

const pid_is_live = async (pid) =>
  Number.isInteger(pid) && pid > 0 && (await readFile(`/proc/${pid}/cmdline`).catch(as_null)) !== null

export const display_in_use = async (display) => {
  const lock = await readFile(`/tmp/.X${display}-lock`, { encoding: 'utf8' }).catch(as_null)
  if (lock === null) return false
  return pid_is_live(Number.parseInt(lock.trim(), 10))
}

export const choose_display = async (start, in_use = display_in_use, span = DISPLAY_SPAN) => {
  for (let display = start; display < start + span; display++) if (!(await in_use(display))) return display
  throw new Error(`dominux: no free display between :${start} and :${start + span - 1}`)
}

const resolve_calls = async (lib) => {
  const [malloc, free, write, close] = await Promise.all([
    lib.symbol('malloc', 'ptr(i64)'),
    lib.symbol('free', 'void(ptr)'),
    lib.symbol('write', 'i64(i32, ptr, i64)'),
    lib.symbol('close', 'i32(i32)'),
  ])
  return {
    malloc: (size) => malloc.call(size),
    free: (ptr) => free.call(ptr),
    write: (fd, ptr, size) => write.call(fd, ptr, size),
    close: (fd) => close.call(fd),
  }
}

const write_all = async (calls, fd, bytes) => {
  let offset = 0
  while (offset < bytes.length) {
    const chunk = bytes.subarray(offset)
    const buffer = await calls.malloc(BigInt(chunk.length))
    await writeMemory(buffer, chunk)
    const written = Number(await calls.write(fd, buffer, BigInt(chunk.length)))
    await calls.free(buffer)
    if (written <= 0) throw new Error(`dominux: displayfd write failed with ${written}`)
    offset += written
  }
}

export const write_displayfd = async (fd, bytes) => {
  const lib = await dlopen(LIBC)
  const calls = await resolve_calls(lib)
  try {
    await write_all(calls, fd, bytes)
  } finally {
    await calls.close(fd).catch(noop)
    await lib.close().catch(noop)
  }
}

export const report_displayfd = async (config, display, write = write_displayfd) => {
  if (config.displayfd === null) return false
  await write(config.displayfd, encode_display(display))
  return true
}
