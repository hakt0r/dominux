// display — `dominux display` reads and sets the live UI scale. The scale file
// is what the server watches; session.json keeps the dpi so the next session
// starts at the same size.

import { env, mkdir, readFile, rename, writeFile } from 'rt:io'
import {
  display_path,
  dpi_from_milli,
  milli_from_dpi,
  parse_scale,
  read_display,
  scale_of,
  write_display,
} from '../../src/display.js'

const the_error = (error) => error
const the_null = () => null
const the_true = () => true
const the_false = () => false
const DPI_TEXT = /^(\d+(?:\.\d+)?)\s*dpi$/i
const USAGE = 2

const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

const config_home = (read_env) => read_env('XDG_CONFIG_HOME') ?? `${read_env('HOME') ?? '/'}/.config`

const config_path = (read_env) => `${config_home(read_env)}/dominux/session.json`

const parse_dpi = (text) => {
  const match = DPI_TEXT.exec(String(text ?? '').trim())
  return match === null ? null : milli_from_dpi(Number(match[1]))
}

const parse_scale_value = (text) => parse_scale(text) ?? parse_dpi(text)

const x_of = (milli) => (milli / 1000).toFixed(2)

const describe = (scale, path) => `${x_of(scale.milli)}x  (${scale.milli} milli, ${scale.dpi} dpi)  ${path}`

const as_json = (scale, path) => JSON.stringify({ milli: scale.milli, dpi: scale.dpi, path })

const read_config = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return {}
  const parsed = await Promise.resolve().then(() => JSON.parse(text)).catch(the_error)
  return parsed instanceof Error || parsed === null || typeof parsed !== 'object' ? {} : parsed
}

const ensure_dir = async (path) => {
  if (path === '' || path === '/' || path === '.') return true
  if (await mkdir(path).then(the_true, the_false)) return true
  const parent = dirname(path)
  if (parent === path) return false
  if (!await ensure_dir(parent)) return false
  return mkdir(path).then(the_true, the_false)
}

const persist_dpi = async (path, milli) => {
  const config = await read_config(path)
  const body = `${JSON.stringify({ ...config, dpi: dpi_from_milli(milli) }, null, 2)}\n`
  const temp = `${path}.tmp`
  if (!await ensure_dir(dirname(path))) return false
  if (!await writeFile(temp, body).then(the_true, the_false)) return false
  return rename(temp, path).then(the_true, the_false)
}

const show = async (path, flags, out) => {
  const scale = await read_display(path)
  if (flags.json === true) {
    out(as_json(scale, path))
    return 0
  }
  const line = describe(scale, path)
  out(scale.at === 0 ? `${line}  (default; no file)` : line)
  return 0
}

const apply = async (display_file, config_file, milli, flags, out, err) => {
  const scale = scale_of(milli)
  const saved = await write_display(display_file, scale)
  if (saved !== true) {
    err(`dominux: cannot write ${display_file}`)
    return 1
  }
  if (!await persist_dpi(config_file, milli)) err(`dominux: scale applied but ${config_file} was not updated`)
  out(flags.json === true ? as_json(scale, display_file) : describe(scale, display_file))
  return 0
}

export const run = async (argv = [], flags = {}, options = {}) => {
  const out = options.out ?? ((line) => console.log(line))
  const err = options.err ?? ((line) => console.error(line))
  const read_env = options.read_env ?? env
  const display_file = options.display_file ?? display_path(read_env)
  const config_file = options.config_file ?? config_path(read_env)
  const [verb, value] = argv
  if (verb === undefined) return show(display_file, flags, out)
  const milli = parse_scale_value(verb === 'scale' ? value : verb)
  if (milli === null) {
    err(verb === 'scale'
      ? `dominux: cannot parse scale '${value ?? ''}'`
      : `dominux: unknown display command or value '${verb}'`)
    return USAGE
  }
  return apply(display_file, config_file, milli, flags, out, err)
}
