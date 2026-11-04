// cli — the launcher's argv and its config file. Pure string handling: flags
// in, a flag/source record out; no display, no catalog, no window.

import { readFile } from 'rt:io'

const the_null = () => null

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
    config: null,
    display: null,
    socket: null,
    print: null,
  }
  const sources = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index])
    const value = argv[index + 1]
    if (arg === '--help' || arg === '-h') flags.help = true
    else if (arg === '--dump-config') flags.dumpConfig = true
    else if (arg === '--json') flags.json = true
    else if (arg === '--html') flags.html = true
    else if (arg === '--webkit') flags.webkit = true
    else if (arg === '--daemon') flags.daemon = true
    else if (arg === '--reindex') flags.reindex = true
    else if (arg === '--no-desktop') sources.desktop = false
    else if (arg === '--no-path') sources.path = false
    else if (arg === '--no-hosts') sources.hosts = false
    else if (arg === '--config') {
      flags.config = value ?? null
      index += 1
    } else if (arg === '--display' || arg === '-d') {
      flags.display = value ?? null
      index += 1
    } else if (arg === '--socket') {
      flags.socket = value ?? null
      index += 1
    } else if (arg === '--print') {
      const takes_value = value !== undefined && !String(value).startsWith('-')
      flags.print = takes_value ? String(value) : ''
      if (takes_value) index += 1
    }
  }
  return { flags, sources }
}

const parse_json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export const read_config = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return {}
  return parse_json(text) ?? {}
}
