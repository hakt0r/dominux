// greeter — the console face of `dominux dm`. It runs on the VT as root, asks
// which profile and which user, and hands the terminal to `su`, which asks for
// the password. No PAM code, no session daemon of our own.

import { readFile, env, stat } from 'rt:io'
import { createScreen, fit, paint, panel, padRight, truncate } from '../tui/ansi.js'
import { glyphs, palette, wordmark } from '../tui/theme.js'
import * as keys from '../tui/keys.js'
import { BUILTIN, profile_names } from '../session/profile.js'
import { human_users } from './users.js'
import { PREFIX, TOOLS_ENTRY, is_tty, self_exe, terminal_size } from '../cli/paths.js'
import { run_inherit, run_trimmed } from '../cli/exec.js'
import { disable, status } from './manager.js'

const the_error = (error) => error
const the_null = () => null

const exists = (path) => Promise.resolve().then(() => stat(path)).then(() => true, () => false)

const shell_quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`
const shell_line = (argv) => argv.map(shell_quote).join(' ')

const command_prefix = async () => {
  const prefix = `${PREFIX}/bin/dominux`
  if (await exists(prefix)) return [prefix]
  return [await self_exe(), 'run', TOOLS_ENTRY, '--']
}

const session_argv = (prefix, profile) => [
  'env', 'XDG_SEAT=seat0', 'XDG_VTNR=1',
  ...prefix, 'session', '--session', profile.name,
]

const handoff = async (screen, action) => {
  await keys.pause()
  screen.exit()
  const result = await Promise.resolve().then(action).catch(the_error)
  screen.enter()
  await keys.resume()
  return result
}

const users = async () => {
  const text = await readFile('/etc/passwd', { encoding: 'utf8' }).catch(the_null)
  const parsed = text === null ? [] : human_users(text)
  return parsed.length === 0 ? [{ name: env('USER') ?? 'root', home: env('HOME') ?? '/' }] : parsed
}

const is_root = async () => (await run_trimmed(['id', '-u'])) === '0'

const items = (state) => [
  ...state.profiles.map((profile) => ({
    id: 'start',
    profile,
    label: `Start ${profile.label}`,
    hint: profile.description,
  })),
  { id: 'console', label: 'Console login', hint: 'Isolate multi-user.target and drop to a text console.' },
  {
    id: 'restore',
    label: 'Restore previous display manager',
    hint: 'Disable dominux-dm and re-enable the manager it replaced.',
  },
  { id: 'reboot', label: 'Reboot', hint: 'systemctl reboot.' },
  { id: 'poweroff', label: 'Power off', hint: 'systemctl poweroff.' },
]

const systemctl = async (verb) => run_inherit(['systemctl', verb])

const activate = async (screen, state, item) => {
  if (item === undefined) return false
  switch (item.id) {
    case 'start': return start(screen, state, item.profile)
    case 'console': await systemctl('isolate multi-user.target'); return true
    case 'restore': {
      const code = await handoff(screen, () => disable({ now: true }))
      state.status = code === 0 ? 'restore scheduled' : 'restore failed; see the journal'
      return code === 0
    }
    case 'reboot': await systemctl('reboot'); return true
    case 'poweroff': await systemctl('poweroff'); return true
    default: return false
  }
}

const start = async (screen, state, profile) => {
  const argv = session_argv(state.prefix, profile)
  const current = env('USER') ?? ''
  const as_root = await is_root()
  if (!as_root && state.user.name !== current) {
    state.status = `cannot switch to ${state.user.name} without root`
    return false
  }
  const command = as_root && state.user.name !== current
    ? ['su', '-l', state.user.name, '-c', shell_line(argv)]
    : argv
  const result = await handoff(screen, () => run_inherit(command))
  state.status = result instanceof Error
    ? `session failed: ${result.message}`
    : `session exited (${result.code ?? result.signal ?? 'unknown'})`
  return false
}

const header = (state, width) => [
  wordmark(),
  paint(padRight(`display manager · ${state.user.name}`, width), { color: palette.dim }),
  '',
]

const compose = (state, size) => {
  const width = Math.max(40, Math.min(Number(size.columns) || 80, 100))
  const lines = header(state, width)
  const body = items(state).map((item, index) => {
    const active = index === state.cursor
    const row = `${active ? glyphs.marker : ' '} ${item.label}`
    return active
      ? paint(fit(row, width - 4), { color: palette.selectedText, background: palette.selection, bold: true })
      : paint(row, { color: palette.text })
  })
  const box = panel({
    width,
    title: 'SESSION',
    lines: body,
    glyphs,
    border: palette.borderActive,
    titleColor: palette.violet,
  })
  const detail = truncate(items(state)[state.cursor]?.hint ?? '', width)
  const status = state.status === '' ? '' : paint(truncate(state.status, width), { color: palette.warn })
  const footer = paint('↑↓ move   ⏎ start   u user   q console', { color: palette.dim })
  return [...lines, ...box.map((line) => fit(line, width)), '', paint(detail, { color: palette.dim }), status, footer]
    .map((line) => fit(line, width))
}

const move = (state, delta) => {
  const count = items(state).length
  state.cursor = (state.cursor + delta + count) % count
}

const cycle_user = (state) => {
  if (state.users.length <= 1) return
  state.userIndex = (state.userIndex + 1) % state.users.length
  state.user = state.users[state.userIndex]
}

const handle = async (screen, state, key, render) => {
  if (key.type === 'interrupt') return true
  if (key.type === 'enter') return activate(screen, state, items(state)[state.cursor])
  if (key.type === 'escape' || key.char === 'q') return activate(screen, state, { id: 'console' })
  if (key.type === 'up' || key.char === 'k') move(state, -1)
  else if (key.type === 'down' || key.char === 'j') move(state, 1)
  else if (key.char === 'u') cycle_user(state)
  await render()
  return false
}

const loop = async (screen, state, render) => {
  while (true) {
    if (await handle(screen, state, await keys.next(), render) === true) return 0
  }
}

const plain = async () => {
  const info = await status()
  console.log(`dominux display manager — current: ${info.current ?? 'none'}`)
  for (const name of profile_names()) console.log(`  ${name.padEnd(10)} ${BUILTIN[name].description}`)
  console.log('  greeter    needs a tty; run `dominux dm greeter` on the VT')
  console.log('  restore    `dominux dm restore --now` switches back to the saved manager')
  return 0
}

const profiles = () => profile_names().map((name) => BUILTIN[name])

export const run = async (argv, flags = {}) => {
  if (flags.list || !(await is_tty())) return plain()
  const state = {
    profiles: profiles(),
    users: await users(),
    userIndex: 0,
    user: null,
    prefix: await command_prefix(),
    cursor: 0,
    status: '',
  }
  state.user = state.users[0]
  const screen = createScreen()
  const opened = await keys.open().then(() => true, the_error)
  if (opened instanceof Error) return plain()
  screen.enter()
  try {
    const render = async () => screen.render(compose(state, await terminal_size()))
    await render()
    return await loop(screen, state, render)
  } finally {
    screen.exit()
    await keys.close()
  }
}
