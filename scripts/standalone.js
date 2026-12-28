// standalone — the compile entry for the shipped binary.
//
// The release is one executable: it is the CLI, and it is the X server when it
// is invoked as `dominux-server` or with `--server`. `jsrex compile` drops
// modules no static import reaches, so these imports are the reachability
// manifest for both halves.

// The runtime always loads rt:web (crypto.subtle shares its digest op), but
// the compiler allowlists modules it finds named in the bundled sources.
import { args } from 'rt:os'

import '../src/version.js'
import '../src/service/worker.js'
import '../tools/cli/subsystem.js'
import '../tools/cli/mesh.js'
import '../tools/cli/args.js'
import '../tools/cli/audio.js'
import '../tools/cli/bar.js'
import '../tools/cli/bundle.js'
import '../tools/cli/display.js'
import '../tools/cli/dm.js'
import '../tools/cli/doctor.js'
import '../tools/cli/help.js'
import '../tools/cli/install.js'
import '../tools/cli/launcher.js'
import '../tools/cli/layout.js'
import '../tools/cli/manifest.js'
import '../tools/cli/paths.js'
import '../tools/cli/seat.js'
import '../tools/cli/service.js'
import '../tools/cli/session.js'
import '../tools/cli/update.js'
import '../tools/tui/launcher.js'

const SERVER_BINARY = 'dominux-server'
const SERVER_FLAG = '--server'

const named = (argv0, name) => String(argv0 ?? '').split('/').pop() === name

const server_mode = (argv) => named(argv[0], SERVER_BINARY) || argv[1] === SERVER_FLAG

const [argv0, ...rest] = args()

if (server_mode([argv0, ...rest])) await (await import('../src/main.js')).boot(rest)
else await import('../tools/dominux.js')
