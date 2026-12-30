import { env } from 'rt:io'

const display_number = (value) => {
  const match = /^:(\d+)/.exec(String(value ?? ''))
  return match === null ? null : match[1]
}

export const inspect_base = (read_env = env, display = null) => {
  const explicit = read_env('DOMINUX_INSPECT_DIR')
  if (typeof explicit === 'string' && explicit !== '') return explicit
  const number = display === null || display === undefined ? display_number(read_env('DISPLAY')) : display_number(display) ?? String(display)
  return `/dev/shm/dominux-inspect-${number ?? '0'}`
}

export const inspect_name = (kind, pid = 0) => {
  const name = String(kind).replace(/[^a-z0-9_-]/gi, '')
  return name === 'server' || name === 'overlay'
    ? `inspect-${name}.json`
    : `inspect-${name}-${Math.max(0, Math.trunc(Number(pid) || 0))}.json`
}

export const inspect_file = (base, kind, pid = 0) => `${base}/${inspect_name(kind, pid)}`
