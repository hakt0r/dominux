// standalone — the compile entry for the shipped CLI.
//
// `jsrex compile` drops modules that no static import reaches, while the CLI
// resolves its verbs dynamically. These imports are the reachability manifest.

import '../src/version.js'
import '../tools/cli/args.js'
import '../tools/cli/bundle.js'
import '../tools/cli/dm.js'
import '../tools/cli/doctor.js'
import '../tools/cli/help.js'
import '../tools/cli/install.js'
import '../tools/cli/layout.js'
import '../tools/cli/manifest.js'
import '../tools/cli/paths.js'
import '../tools/cli/service.js'
import '../tools/cli/session.js'
import '../tools/cli/update.js'
import '../tools/tui/launcher.js'

await import('../tools/dominux.js')
