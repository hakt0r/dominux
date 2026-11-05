// session-bar — the rig's entry for the dominux bar. src/bar/main.js exports
// run() but has no CLI of its own (the CLI lives in tools/, which the initramfs
// does not stage), so this calls exactly the run() that `dominux bar` calls.
// The i3 exec line starts it, so it inherits $I3SOCK.

import { args, exit } from 'rt:os'
import { run } from '../src/bar/main.js'

const the_error = (error) => error

const code = await run(args().slice(1)).catch(the_error)
if (code instanceof Error) {
  console.error(`session-bar: ${code.message}`)
  exit(1)
}
if (typeof code === 'number' && code !== 0) exit(code)
