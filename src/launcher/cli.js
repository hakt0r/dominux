import { readFile } from 'rt:io'
import { the_null } from '../async.js'
import { parse_json } from './json.js'
const VALUES = Object.freeze({ '--config': 'config', '--display': 'display', '-d': 'display', '--socket': 'socket' })
const BOOLS = Object.freeze({
  '--help': 'help',
  '-h': 'help',
  '--dump-config': 'dumpConfig',
  '--json': 'json',
  '--html': 'html',
  '--webkit': 'webkit',
  '--daemon': 'daemon',
  '--reindex': 'reindex',
  '--settings': 'settings',
})
const NO = Object.freeze({ '--no-desktop': 'desktop', '--no-path': 'path', '--no-hosts': 'hosts' })
export const USAGE = `dominux launcher — search applications, commands, files and ssh hosts

usage: dominux launcher [flags]

  --print [QUERY]   run one query and print the ranked rows, then exit
  --json            print the whole view model as JSON
  --html            print the page document for the --print query, then exit
  --dump-config     print the default launcher.json
  --config FILE     read a different config file
  --display N       display to connect to (default $DISPLAY, else :0)
  --socket PATH     X11 unix socket path instead of a display number
  --webkit          draw in the WebKit popup instead of the native surface
  --daemon          stay resident with the window prewarmed and hidden
  --reindex         rescan the catalog (via the resident launcher when one runs)
  --settings        open the settings dialog (via the resident launcher when one runs)
  --no-desktop      skip .desktop entries
  --no-path         skip $PATH executables
  --no-hosts        skip ~/.ssh/config hosts
  --help            this text

type a fragment, Enter runs, Tab walks into the verbs and then their argument,
Escape closes. A plain invocation toggles an already-resident launcher.`
export const parse = (argv = []) => {
  const flags = {
      help: false,
      dumpConfig: false,
      json: false,
      html: false,
      webkit: false,
      daemon: false,
      reindex: false,
      settings: false,
      config: null,
      display: null,
      socket: null,
      print: null,
    },
    sources = {},
    positional = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index]), value = argv[index + 1]
    if (BOOLS[arg] !== undefined) flags[BOOLS[arg]] = true
    else if (NO[arg] !== undefined) sources[NO[arg]] = false
    else if (VALUES[arg] !== undefined) {
      flags[VALUES[arg]] = value ?? null
      index += 1
    } else if (arg === '--print') {
      const takes = value !== undefined && !String(value).startsWith('-')
      flags.print = takes ? String(value) : ''
      if (takes) index += 1
    } else positional.push(arg)
  }
  return { flags, sources, positional }
}

export const read_config = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  return text === null ? {} : parse_json(text) ?? {}
}
