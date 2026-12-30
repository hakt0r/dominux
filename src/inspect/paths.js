import { env } from 'rt:io'
import { display_path } from '../display.js'

export const inspect_base = (read_env = env, display_path_of = null) => {
  const explicit = read_env('DOMINUX_INSPECT_DIR')
  if (typeof explicit === 'string' && explicit !== '') return explicit
  const source = display_path_of ?? display_path(read_env)
  const cut = String(source).lastIndexOf('/')
  return cut > 0 ? String(source).slice(0, cut) : '/tmp'
}

export const inspect_name = (kind, pid = 0) => {
  const name = String(kind).replace(/[^a-z0-9_-]/gi, '')
  return name === 'server' || name === 'overlay'
    ? `inspect-${name}.json`
    : `inspect-${name}-${Math.max(0, Math.trunc(Number(pid) || 0))}.json`
}

export const inspect_file = (base, kind, pid = 0) => `${base}/${inspect_name(kind, pid)}`
