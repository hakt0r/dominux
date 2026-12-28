import { IOCTL, load_ioctl, open_tty, pointer_ioctl, scalar_ioctl } from './console.js'
import { noop, the_error } from '../async.js'
const KDGKBMODE = 0x4b44, KDSKBMODE = 0x4b45, K_OFF = 0x04, K_XLATE = 0x01, INT_SIZE = 4, CTRL_CODES = [29, 97]
const ALT_CODES = [56, 100]
const FKEY_VTS = new Map([[59, 1], [60, 2], [61, 3], [62, 4], [63, 5], [64, 6], [65, 7], [66, 8], [67, 9], [68, 10], [
  87,
  11,
], [88, 12]])
const TTY_PATHS = Object.freeze(['/dev/tty', '/dev/tty0', '/dev/console'])
const held = (keys, codes) => codes.some((code) => keys.has(code))
const is_fd = (opened) => Number.isInteger(opened?.fd) && opened.fd >= 0
export const IDLE_VT = Object.freeze({ active: false, switch_to: async () => null, close: async () => null })
export const vt_target = (keys, code) => {
  if (!FKEY_VTS.has(code) || !held(keys, CTRL_CODES) || !held(keys, ALT_CODES)) return 0
  return FKEY_VTS.get(code)
}
const read_kbd_mode = async (shim, fd) => {
  const bytes = await pointer_ioctl(shim, fd, KDGKBMODE, INT_SIZE).catch(the_error)
  if (bytes instanceof Error) return -1
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0, true)
}
const discard = async (shim, opened) => {
  await shim.close(opened.fd).catch(noop)
  return IDLE_VT
}
const console_control = (shim, ioctl, opened, previous) => {
  const set_mode = (mode) => scalar_ioctl(shim, ioctl, opened.fd, KDSKBMODE, mode).catch(the_error)
  return {
    active: true,
    switch_to: (target) => scalar_ioctl(shim, ioctl, opened.fd, IOCTL.VT_ACTIVATE, target).catch(the_error),
    close: async () => {
      await set_mode(previous)
      await shim.close(opened.fd).catch(noop)
    },
  }
}
// KDSKBMODE K_OFF silences the console keymap (as Xorg does) so Super+arrows stay X bindings.
export const create_vt_control = async (
  { shim, opener = (device) => open_tty(TTY_PATHS, device), ioctl = load_ioctl, read_mode = read_kbd_mode } = {},
) => {
  const opened = await Promise.resolve().then(() => opener(shim)).catch(the_error)
  if (!is_fd(opened)) return IDLE_VT
  const io = await Promise.resolve().then(() => ioctl()).catch(the_error)
  if (io instanceof Error) return discard(shim, opened)
  const previous = await Promise.resolve().then(() => read_mode(shim, opened.fd)).catch(the_error)
  const saved = previous instanceof Error || !(previous >= 0) ? K_XLATE : previous
  const off = await scalar_ioctl(shim, io, opened.fd, KDSKBMODE, K_OFF).catch(the_error)
  if (off instanceof Error) return discard(shim, opened)
  return console_control(shim, io, opened, saved)
}
