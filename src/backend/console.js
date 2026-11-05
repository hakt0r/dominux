// console — the virtual console's screen as the kernel left it. A fallback for
// hosts without journald, and the QEMU rig's only source of real boot text.

import { readFile } from 'rt:io'

export const CONSOLE_ROWS = 25
export const CONSOLE_COLS = 80
export const DEFAULT_PATH = '/dev/vcs1'
export const CONSOLE_PATH = '/dev/console'
export const ACTIVE_PATH = '/sys/class/tty/tty0/active'
export const POLL_MS = 1000

const VCS_PREFIX = '/dev/vcs'
const ACTIVE_VT = /tty(\d+)/

const the_null = () => null
const the_error = (error) => error

const decoder = new TextDecoder('utf-8', { fatal: false })

const is_blank = (line) => line.trim() === ''

const clean_row = (row) =>
  row.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+$/, '')

export const parse_screen = (data, { rows = CONSOLE_ROWS, cols = CONSOLE_COLS } = {}) => {
  const text = typeof data === 'string' ? data : decoder.decode(data ?? new Uint8Array())
  const height = Math.max(1, Math.floor(rows))
  const width = Math.max(1, Math.floor(cols))
  const out = []
  for (let row = 0; row < height; row++) {
    const from = row * width
    out.push(clean_row(text.slice(from, from + width)))
  }
  return out
}

export const tail_lines = (screen) =>
  (Array.isArray(screen) ? screen : []).filter((line) => typeof line === 'string' && !is_blank(line))

export const new_lines = (previous, next) => {
  const before = Array.isArray(previous) ? previous : []
  const after = Array.isArray(next) ? next : []
  if (before.length === 0) return after
  const limit = Math.min(before.length, after.length)
  for (let shared = limit; shared > 0; shared--) {
    let same = true
    for (let index = 0; index < shared; index++) {
      if (before[before.length - shared + index] !== after[index]) {
        same = false
        break
      }
    }
    if (same) return after.slice(shared)
  }
  return after
}

const active_vt_number = async ({ read = readFile } = {}) => {
  const name = await Promise.resolve()
    .then(() => read(ACTIVE_PATH, { encoding: 'utf8' }))
    .catch(the_null)
  const match = ACTIVE_VT.exec(String(name ?? ''))
  return match === null ? null : Number(match[1])
}

const console_candidates = (path, vt) => {
  const wanted = [
    path ?? DEFAULT_PATH,
    vt === null || vt === undefined ? null : `${VCS_PREFIX}${vt}`,
    CONSOLE_PATH,
  ]
  const unique = []
  for (const candidate of wanted) {
    if (candidate !== null && !unique.includes(candidate)) unique.push(candidate)
  }
  return unique
}

export const read_console = async ({
  rows = CONSOLE_ROWS,
  cols = CONSOLE_COLS,
  read = readFile,
  active = active_vt_number,
  path = null,
} = {}) => {
  const vt = path === null ? await Promise.resolve().then(() => active({ read })).catch(the_null) : null
  let blank = null
  for (const candidate of console_candidates(path, vt)) {
    const data = await Promise.resolve().then(() => read(candidate)).catch(the_null)
    if (data === null || data === undefined) continue
    const screen = parse_screen(data, { rows, cols })
    if (tail_lines(screen).length > 0) return screen
    if (blank === null) blank = screen
  }
  return blank ?? []
}

export const console_lines = async (options = {}) => tail_lines(await read_console(options))

export const create_console_source = ({
  read = read_console,
  rows = CONSOLE_ROWS,
  cols = CONSOLE_COLS,
  interval_ms = POLL_MS,
} = {}) => {
  let previous = null
  let lastPoll = -Infinity
  let polling = false

  const poll = (t = Date.now()) => {
    if (polling || t - lastPoll < interval_ms) return Promise.resolve(null)
    lastPoll = t
    polling = true
    return Promise.resolve()
      .then(() => read({ rows, cols }))
      .catch(the_error)
      .then((screen) => {
        polling = false
        if (screen instanceof Error || !Array.isArray(screen)) return null
        const next = tail_lines(screen)
        const added = new_lines(previous, next)
        previous = next
        return added.length === 0 ? null : added
      })
  }

  return {
    poll,
  }
}
