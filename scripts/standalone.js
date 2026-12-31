// standalone — the compile entry for the shipped binary.
//
// The release is one executable: it is the CLI, and it is the X server when it
// is invoked as `dominux-server` or with `--server`. `jsrex compile` keeps
// literal import targets reachable without evaluating them, so the CLI
// subcommands stay bundled through the loader table in tools/cli/dispatch.js.
// The runtime always loads rt:web (crypto.subtle shares its digest op), but the
// compiler allowlists modules it finds named in the bundled sources.
import { args } from 'rt:os'
import '../src/version.js'

const SERVER_BINARY = 'dominux-server'
const SERVER_FLAG = '--server'

const named = (argv0, name) => String(argv0 ?? '').split('/').pop() === name

const INSPECT_FLAG = /^--inspect(?:-brk)?(?:=|$)/
const without_inspect = (argv) => {
  let index = 1
  while (index < argv.length && INSPECT_FLAG.test(String(argv[index]))) index += 1
  return [argv[0], ...argv.slice(index)]
}
const server_mode = (argv) => named(argv[0], SERVER_BINARY) || argv[1] === SERVER_FLAG

const [argv0, ...rest] = without_inspect(args())

if (server_mode([argv0, ...rest])) await (await import('../src/main.js')).boot(rest)
else await import('../tools/dominux.js')
