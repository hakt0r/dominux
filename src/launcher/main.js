// main — the launcher entry point. Today it loads the catalog, replays one
// query and prints it (`--print`); the interactive window waits on the popup
// host's key path. Errors are exit codes, never stack traces.

import { readFile } from 'rt:io'
import { create_command } from './command.js'
import { config_path, normalize_config, sample_config, usage_path } from './config.js'
import { launcher_document } from './document.js'
import { load_catalog } from './load.js'
import { create_usage, read_usage } from './usage.js'

const NOT_WIRED = 3
const the_null = () => null

const USAGE = `dominux launcher — search applications, commands and ssh hosts

usage: dominux launcher [flags]

  --print [QUERY]   run one query and print the ranked rows, then exit
  --json            print the whole view model as JSON
  --html            print the page document for the --print query, then exit
  --dump-config     print the default launcher.json
  --config FILE     read a different config file
  --no-desktop      skip .desktop entries
  --no-path         skip $PATH executables
  --no-hosts        skip ~/.ssh/config hosts
  --help            this text

without --print the interactive window starts on the current $DISPLAY.`

export const parse = (argv = []) => {
  const flags = { help: false, dumpConfig: false, json: false, html: false, config: null, print: null }
  const sources = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index])
    const value = argv[index + 1]
    if (arg === '--help' || arg === '-h') flags.help = true
    else if (arg === '--dump-config') flags.dumpConfig = true
    else if (arg === '--json') flags.json = true
    else if (arg === '--html') flags.html = true
    else if (arg === '--no-desktop') sources.desktop = false
    else if (arg === '--no-path') sources.path = false
    else if (arg === '--no-hosts') sources.hosts = false
    else if (arg === '--config') {
      flags.config = value ?? null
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

const print_rows = (view, json) => {
  if (json) {
    console.log(JSON.stringify(view, null, 2))
    return
  }
  const pane = view.panes[view.stage]
  for (const [index, row] of pane.rows.entries()) {
    const marker = index === pane.cursor ? '>' : ' '
    const detail = row.detail === '' ? '' : `  ${row.detail}`
    console.log(`${marker} ${row.label}${detail}  [${row.kind}]`)
  }
  if (pane.rows.length === 0) console.log('(no matches)')
}

export const run = async (argv = []) => {
  const { flags, sources } = parse(argv)
  if (flags.help) {
    console.log(USAGE)
    return 0
  }
  if (flags.dumpConfig) {
    console.log(sample_config().trimEnd())
    return 0
  }
  if (flags.json && flags.print === null) flags.print = ''
  if (flags.html && flags.print === null) flags.print = ''
  const config = normalize_config(await read_config(config_path(flags.config)), { sources })
  const catalog = await load_catalog(config)
  if (flags.print === null) {
    console.error(`dominux launcher: the interactive window is not wired yet; ${catalog.objects.length} objects loaded.`)
    console.error('dominux launcher: use --print QUERY to inspect the same ranking the window will show.')
    return NOT_WIRED
  }
  const usage = create_usage({ entries: await read_usage(config.usagePath ?? usage_path()) })
  const command = create_command({ objects: catalog.objects, actions: catalog.actions, usage })
  command.key({ type: 'query', text: flags.print })
  if (flags.html) console.log(launcher_document(command.view()))
  else print_rows(command.view(), flags.json)
  return 0
}
