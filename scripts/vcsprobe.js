// vcsprobe — read the first console-screen row the kernel exposes at /dev/vcs1.
// A blank rig (no fbcon, console=ttyS0) prints spaces; the point is that the
// device is readable and to show exactly what the splash could mirror.

import { exit } from 'rt:os'
import { load_shim, read_bytes } from '../src/backend/shim.js'

const VCS_PATH = '/dev/vcs1'
const VCS_LEN = 80
const O_RDONLY = 0
const BLANK = 0x20
const NUL = 0x00

const the_error = (error) => error
const printable = (byte) => (byte >= 0x20 && byte < 0x7f ? byte : BLANK)

const main = async () => {
  const shim = await load_shim()
  const fd = await shim.open(VCS_PATH, O_RDONLY, 0).catch(the_error)
  if (fd instanceof Error || fd < 0) {
    console.log(`VCSREAD fail open ${VCS_PATH}`)
    return 1
  }
  const ptr = await shim.alloc(VCS_LEN)
  const count = await shim.read(fd, ptr, VCS_LEN).catch(the_error)
  const bytes = count instanceof Error || count <= 0 ? new Uint8Array(0) : await read_bytes(ptr, count)
  await shim.free(ptr).catch(the_error)
  await shim.close(fd).catch(the_error)
  if (count instanceof Error || count < 0) {
    console.log(`VCSREAD fail read ${VCS_PATH}`)
    return 1
  }
  const text = new TextDecoder().decode(bytes.map(printable))
  const blank = bytes.length === 0 || bytes.every((byte) => byte === BLANK || byte === NUL)
  const hex = [...bytes.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  console.log(`VCSREAD ${text}`)
  console.log(`VCSLEN ${count} VCSBLANK ${blank ? 1 : 0} VCSHEX ${hex}`)
  return 0
}

const status = await main().catch((error) => {
  console.log(`VCSREAD fail ${error?.message ?? String(error)}`)
  return 1
})
if (status !== 0) exit(status)
