// launcher — the full-screen dominux launcher and its screens.

import { stat } from 'rt:io'
import { DATA_DIR, HOMEPAGE_URL, VERSION, is_tty, terminal_size } from '../cli/paths.js'
import { back, createScreen, fit, paint, panel, padRight, RESET, truncate, visibleWidth, wrap } from './ansi.js'
import { detail as install_detail, items as INSTALL } from './installer.js'
import { DM, SESSIONS, dm_detail, sessions_detail } from './menus.js'
import { plain as plain_summary } from './plain.js'
import { glyphs, logo, palette, tagline, wordmark } from './theme.js'
import * as keys from './keys.js'

const MODULES = {
  doctor: () => import('../cli/doctor.js'), update: () => import('../cli/update.js'),
  service: () => import('../cli/service.js'), install: () => import('../cli/install.js'),
  session: () => import('../cli/session.js'), dm: () => import('../cli/dm.js'),
}

const BACK = { id: 'back', label: 'Back', hint: 'Return to the launcher menu.' }
const HOME = Object.freeze([
  { id: 'session', label: 'Start session', hint: 'Hand the terminal to the compositor: a Vulkan-only X11 session on the bare KMS plane. No GL, no legacy.' },
  { route: 'sessions', label: 'Session profiles', hint: 'Start the default dominux+i3 session or a smaller profile. Each profile is an editable JSON file.' },
  { route: 'dm', label: 'Display manager', hint: 'Install dominux-dm as the systemd display manager, or switch back to the previous one.' },
  { route: 'install', label: 'Install / Repair', hint: 'Write the runtime into ~/.local/share/dominux, refresh the systemd user units and link ~/.local/bin/dominux.' },
  { route: 'update', label: 'Update', hint: 'Compare the installed build with the release channel, verify the checksum and swap atomically.' },
  { route: 'services', label: 'Services', hint: 'Manage the systemd user units: enable, start, stop and inspect their state.' },
  { route: 'doctor', label: 'Doctor', hint: 'Probe the machine: DRM nodes, Vulkan ICDs, input devices and install integrity.' },
  { route: 'about', label: 'About', hint: 'Version, homepage and how to audit the tree yourself.' },
  { id: 'quit', label: 'Quit', hint: 'Close the launcher and return to the shell. Nothing is written.' },
])
const UPDATE = Object.freeze([
  { id: 'update-check', label: 'Check for updates', hint: 'Ask the release channel for the newest manifest. The network is touched only when you ask.' },
  { id: 'update-install', label: 'Install update', hint: 'Download, verify and install the latest release over the current one.' },
  BACK,
])
const SERVICES = Object.freeze([
  { id: 'service-enable', label: 'Enable units', hint: 'Install the systemd user units and link them into the default target.' },
  { id: 'service-start', label: 'Start units', hint: 'Start the dominux user units now.' },
  { id: 'service-stop', label: 'Stop units', hint: 'Stop the dominux user units now.' },
  { id: 'service-status', label: 'Status', hint: 'Print the units and their current state.' },
  BACK,
])
const HELP = Object.freeze([
  ['↑ ↓ / j k', 'move the selection'],
  ['⏎', 'activate the selection'],
  ['1 … 9', 'quick jump to a row'],
  ['esc', 'back, or quit from home'],
  ['q', 'quit the launcher'],
  ['?', 'toggle this help'],
  ['^C', 'abandon the launcher'],
])
const TITLES = Object.freeze({
  home: ['MENU', 'INSPECT'], update: ['RELEASE', 'RELEASE'], services: ['UNITS', 'UNITS'],
  install: ['INSTALL', 'PLAN'], doctor: ['CHECKS', 'DETAIL'], about: ['ABOUT', 'ABOUT'],
  sessions: ['PROFILES', 'DETAIL'], dm: ['DISPLAY', 'DETAIL'],
})
const VIEWS = Object.freeze({ home: HOME, update: UPDATE, services: SERVICES, install: INSTALL, about: [BACK], sessions: SESSIONS, dm: DM })
const state = {
  view: 'home', cursor: 0, status: '', help: false, suspended: false,
  installed: null, doctor: null, doctorNote: '', update: null, updateNote: '', flags: {},
}

const screen = createScreen()
const the_error = (error) => error
const the_null = () => null
const found = () => true
const missing = () => false
const exists = (path) => stat(path).then(found, missing)
const load = (name) => MODULES[name]().catch(the_error)
const version_of = (value) => (typeof value === 'string' ? value : value?.latest ?? value?.version ?? value?.tag ?? null)
const headline = (text) => paint(text, { color: palette.violet, bold: true })
const focus = (text) => paint(text, { color: palette.accent, bold: true })
const note = (text, width) => wrap(text ?? '', width).map((line) => paint(line, { color: palette.text }))
const kv = (label, value) => paint(padRight(label, 10), { color: palette.dim }) + paint(String(value), { color: palette.text })
const center = (text, width) => `${' '.repeat(Math.max(0, Math.floor((width - visibleWidth(text)) / 2)))}${text}`

const normalize_checks = (value) => {
  const list = Array.isArray(value) ? value : Array.isArray(value?.checks) ? value.checks : []
  return list.map((entry, index) => (typeof entry === 'string'
    ? { name: entry, ok: true, detail: '' }
    : { name: entry?.name ?? entry?.label ?? entry?.id ?? `check ${index + 1}`, ok: entry?.ok ?? entry?.passed ?? (entry?.error === undefined), detail: entry?.detail ?? entry?.message ?? '' }))
}

const installed_text = () => (state.installed === null ? 'checking' : state.installed ? 'present' : 'not installed')
const update_text = () => {
  if (state.update === null) return state.updateNote === '' ? 'not checked' : state.updateNote
  const latest = version_of(state.update)
  return latest === null ? 'checked' : latest === VERSION ? `${latest} (current)` : `${latest} available`
}
const doctor_text = () => {
  if (state.doctor === null) return state.doctorNote === '' ? 'not checked' : state.doctorNote
  const failing = state.doctor.filter((check) => !check.ok).length
  return failing === 0 ? 'all checks pass' : `${failing} failing`
}
const vulkan_state = () => {
  if (state.doctor === null) return null
  const checks = state.doctor.filter((check) => /vulkan|drm|gpu/i.test(check.name))
  return checks.length === 0 ? null : checks.every((check) => check.ok) ? 'ok' : 'check'
}
const chip = (label, tone) => paint(` ${label} `, { background: tone, color: palette.bg, bold: true })
const chips = () => {
  const parts = [chip(`v${VERSION}`, palette.accent), chip(installed_text(), state.installed === true ? palette.good : state.installed === false ? palette.warn : palette.border)]
  const vulkan = vulkan_state()
  if (vulkan !== null) parts.push(chip(`vulkan ${vulkan}`, vulkan === 'ok' ? palette.good : palette.bad))
  if (state.doctor !== null) {
    const failing = state.doctor.filter((check) => !check.ok).length
    parts.push(chip(failing === 0 ? 'doctor ok' : `${failing} failing`, failing === 0 ? palette.good : palette.bad))
  }
  return parts.join(' ')
}

const doctor_items = () => {
  const rerun = { id: 'doctor-rerun', label: 'Re-run checks', hint: 'Probe the machine again.' }
  if (state.doctor === null) return [rerun, BACK]
  const checks = state.doctor.map((check) => ({
    id: 'doctor-check', check, hint: check.detail === '' ? check.name : `${check.name}: ${check.detail}`,
    label: `${check.ok ? glyphs.ok : glyphs.fail} ${check.name}`,
  }))
  return [...checks, rerun, BACK]
}
const items_of = () => (state.view === 'doctor' ? doctor_items() : VIEWS[state.view] ?? HOME)
const selected = () => items_of()[state.cursor]
const go = (view) => {
  state.view = view
  state.cursor = 0
  state.status = ''
}
const window_start = (count, slots) => Math.max(0, Math.min(state.cursor - Math.floor(slots / 2), count - slots))
const item_row = (inner, item, index) => {
  const active = index === state.cursor
  const body = `${active ? glyphs.marker : ' '} ${index < 9 ? index + 1 : '·'}  ${item.label}`
  return active
    ? paint(fit(body, inner), { color: palette.selectedText, background: palette.selection, bold: true })
    : paint(body, { color: palette.text })
}
const menu_rows = (width, items, slots) => {
  const start = window_start(items.length, slots)
  return items.slice(start, start + slots).map((item, offset) => item_row(width - 4, item, start + offset))
}
const DETAILS = {
  home: (width) => [
    focus(selected()?.label ?? ''), ...note(selected()?.hint, width), '', headline('STATE'),
    kv('version', VERSION), kv('install', installed_text()), kv('update', update_text()),
    kv('doctor', doctor_text()), kv('home', HOMEPAGE_URL),
  ],
  update: (width) => [
    headline('RELEASE'), kv('current', VERSION), kv('latest', version_of(state.update) ?? 'unknown'),
    kv('status', update_text()), '', ...note(selected()?.hint, width),
    ...(state.updateNote === '' ? [] : [paint(state.updateNote, { color: palette.warn })]),
  ],
  services: (width) => [
    headline('SYSTEMD USER UNITS'), '',
    ...SERVICES.slice(0, 4).flatMap((item) => [focus(item.label), ...note(item.hint, width), '']),
  ],
  install: install_detail,
  about: (width) => [
    focus('DOMINUX'), paint(tagline, { color: palette.dim }), '',
    kv('version', VERSION), kv('homepage', HOMEPAGE_URL), kv('prefix', DATA_DIR), '',
    ...note('The launcher is plain ESM on jsrex. The server is small enough to audit: tools/, src/ and kernel/ are the whole tree. No network access happens unless you choose Update.', width), '',
    paint(`audit: verify against ${DATA_DIR}/manifest.json`, { color: palette.dim }),
  ],
  doctor: (width) => {
    const check = selected()?.check
    const head = check === undefined
      ? [headline('PROBES'), ...note('Doctor looks at the DRM nodes, the Vulkan ICDs, the input devices and the install manifest.', width)]
      : [paint(`${check.ok ? 'PASS' : 'FAIL'} · ${check.name}`, { color: check.ok ? palette.good : palette.bad, bold: true }), ...note(check.detail, width)]
    return [...head, '', kv('result', doctor_text()), ...(state.doctorNote === '' ? [] : [paint(state.doctorNote, { color: palette.warn })])]
  },
  sessions: (width) => sessions_detail(width, selected()),
  dm: (width) => dm_detail(width, selected()),
}
const detail_of = (width) => (DETAILS[state.view] ?? DETAILS.about)(width)
const help_rows = () => HELP.map(([binding, what]) => paint(padRight(binding, 12), { color: palette.accent, bold: true }) + paint(what, { color: palette.text }))
const fit_rows = (rows, height, width) => {
  const out = rows.slice(0, Math.max(0, height))
  while (out.length < height) out.push('')
  return out.map((row) => fit(row, width))
}
const status_line = () => {
  const message = String(state.status === '' ? selected()?.hint ?? '' : state.status).replace(/\s+/g, ' ')
  return paint(`dominux › ${state.view}`, { color: palette.violet, bold: true }) + `  ${paint(truncate(message, 96), { color: palette.dim })}`
}
const footer = () => {
  const entry = (key, label) => paint(` ${key} `, { background: palette.surface, color: palette.accent, bold: true }) + paint(` ${label} `, { color: palette.dim })
  return [entry('↑↓', 'move'), entry('⏎', 'select'), entry('esc', 'back'), entry('q', 'quit'), entry('?', 'help')].join('')
}
const frame_line = (content, size, width, offset) => {
  const padded = padRight(' '.repeat(offset) + fit(content, width), Math.max(width, size.columns - 1))
  return `${back(palette.bg)}${padded.replace(/\x1b\[0m/g, `${RESET}${back(palette.bg)}`)}${RESET}`
}
const compose = (size) => {
  const columns = Math.max(12, Math.min(Number(size.columns) || 80, 1000))
  const rows = Math.max(6, Math.min(Number(size.rows) || 24, 500))
  const width = Math.max(12, Math.min(columns - 2, 110))
  const offset = Math.max(0, Math.floor((columns - width) / 2))
  const budget = Math.max(6, rows - 1)
  const wide = width >= 92
  const head = []
  if (budget >= 20) {
    const mark = logo(width)
    const lead = ' '.repeat(Math.max(0, Math.floor((width - visibleWidth(mark[0])) / 2)))
    head.push(...mark.map((line) => lead + line), '')
    if (budget >= 30) head.push(center(paint(tagline, { color: palette.dim }), width), '')
  } else if (budget >= 10) {
    head.push(center(wordmark(), width), '')
  }
  head.push(center(chips(), width), '')
  const tail = ['', fit(status_line(), width), fit(footer(), width)]
  const room = Math.max(3, budget - head.length - tail.length)
  const lines = [...head]
  if (state.help === true) {
    const help_width = Math.min(width, 72)
    const box = panel({ width: help_width, title: 'KEYS', lines: help_rows(), glyphs, border: palette.borderActive, titleColor: palette.accent })
    const pad = ' '.repeat(Math.max(0, Math.floor((width - help_width) / 2)))
    lines.push(...box.map((line) => pad + line))
  } else {
    const items = items_of()
    const slots = Math.max(1, Math.min(items.length, room - 2))
    const [menu_title, side_title] = TITLES[state.view] ?? TITLES.home
    if (wide === true) {
      const menu_width = Math.floor((width - 1) * 0.46)
      const side_width = width - menu_width - 1
      const height = Math.min(room, Math.max(slots + 2, Math.floor(budget / 2)))
      const menu = panel({ width: menu_width, title: menu_title, lines: fit_rows(menu_rows(menu_width, items, slots), height - 2, menu_width - 4), glyphs, border: palette.borderActive, titleColor: palette.violet })
      const side = panel({ width: side_width, title: side_title, lines: fit_rows(detail_of(side_width - 4), height - 2, side_width - 4), glyphs, border: palette.border, titleColor: palette.accent })
      lines.push(...menu.map((line, index) => `${line} ${side[index]}`))
    } else {
      const menu = panel({ width, title: menu_title, lines: menu_rows(width, items, slots), glyphs, border: palette.borderActive, titleColor: palette.violet })
      lines.push(...menu)
      const spare = budget - head.length - menu.length - tail.length
      if (spare >= 4) {
        const side = panel({ width, title: side_title, lines: fit_rows(detail_of(width - 4), spare - 2, width - 4), glyphs, border: palette.border, titleColor: palette.accent })
        lines.push(...side)
      }
    }
  }
  const floor = budget - tail.length
  while (lines.length < floor) lines.push('')
  lines.push(...tail)
  return lines.slice(0, budget).map((line) => frame_line(line, size, width, offset))
}

let painting = Promise.resolve()
const paint_once = async () => {
  if (state.suspended === true) return
  const size = await terminal_size()
  screen.render(compose(size))
}
const render = () => {
  painting = painting.then(paint_once, the_error)
  return painting
}
const probe_module = async (name, method, apply) => {
  const module = await load(name)
  if (module instanceof Error || typeof module[method] !== 'function') return apply(null, `${name}: unavailable`)
  const result = await Promise.resolve().then(() => module[method]()).catch(the_error)
  apply(result instanceof Error ? null : result, result instanceof Error ? result.message : '')
}
const check_doctor = (announce = false) => {
  if (announce === true) state.status = 'probing the machine'
  return probe_module('doctor', 'checks', (result, note_text) => {
    state.doctor = result === null ? null : normalize_checks(result)
    state.doctorNote = note_text
    if (announce === true) state.status = `doctor: ${doctor_text()}`
  })
}
const check_update = (announce = false) => {
  if (announce === true) state.status = 'asking the release channel'
  return probe_module('update', 'check', (result, note_text) => {
    state.update = result
    state.updateNote = note_text
    if (announce === true) state.status = `update: ${update_text()}`
  })
}
const probe = () => Promise.all([exists(`${DATA_DIR}/current`).then((present) => { state.installed = present }), check_doctor()]).then(() => render(), the_error)
const background = (task) => {
  task.then(() => render(), the_error)
}
const handoff = async (action) => {
  state.suspended = true
  await keys.pause()
  screen.exit()
  const result = await Promise.resolve().then(action).catch(the_error)
  screen.enter()
  await keys.resume()
  state.suspended = false
  return result
}
const run_module = async (name, argv = [], flags = state.flags) => {
  const module = await load(name)
  if (module instanceof Error || typeof module.run !== 'function') {
    state.status = `${name}: unavailable in this build`
    return
  }
  const code = await handoff(() => module.run(argv, flags))
  state.status = code instanceof Error ? `${name}: ${code.message}` : `${name}: exit ${code ?? 0} — back at the launcher`
}
const start_session = async () => {
  const module = await load('session')
  if (module instanceof Error || typeof module.run !== 'function') {
    state.status = 'session: unavailable in this build'
    return
  }
  state.status = 'handing the terminal to the session'
  const code = await handoff(() => module.run([], { service: false }))
  state.status = code instanceof Error ? `session: ${code.message}` : 'session ended — back at the launcher'
}

const SERVICE_VERBS = Object.freeze({ 'service-enable': 'enable', 'service-start': 'start', 'service-stop': 'stop', 'service-status': 'status' })
const activate = async (item) => {
  if (item.id === 'quit') return 'quit'
  if (item.route !== undefined) return go(item.route)
  if (item.id === 'back') return go('home')
  if (item.session !== undefined) return await run_module('session', [], { ...state.flags, session: item.session })
  if (item.dm !== undefined) return await run_module('dm', [item.dm])
  if (SERVICE_VERBS[item.id] !== undefined) return await run_module('service', [SERVICE_VERBS[item.id]])
  switch (item.id) {
    case 'session': return await start_session()
    case 'install-run': return await run_module('install', [], { ...state.flags, yes: true })
    case 'update-check': return background(check_update(true))
    case 'update-install': return await run_module('update')
    case 'doctor-rerun': return background(check_doctor(true))
    case 'doctor-check': state.status = selected()?.hint ?? ''
  }
}

const move = async (delta) => {
  const count = items_of().length
  state.cursor = (state.cursor + delta + count) % count
  await render()
}
const select = async () => {
  const item = selected()
  if (item === undefined) return false
  if (await activate(item) === 'quit') return true
  await render()
  return false
}
const jump = async (index) => {
  if (index >= items_of().length) return
  state.cursor = index
  await select()
}
const leave = async () => {
  if (state.view === 'home') return true
  go('home')
  await render()
  return false
}
const DELTA = Object.freeze({ up: -1, down: 1, k: -1, j: 1 })
const handle = async (key) => {
  if (key.type === 'interrupt') return true
  if (state.help === true) {
    state.help = false
    await render()
    return false
  }
  if (key.type === 'escape') return await leave()
  if (key.type === 'enter') return await select()
  const delta = key.type === 'char' ? DELTA[key.char] : DELTA[key.type]
  if (delta !== undefined) { await move(delta); return false }
  if (key.type !== 'char') return false
  if (key.char === 'q') return true
  if (key.char === '?') { state.help = true; await render(); return false }
  if (key.char >= '1' && key.char <= '9') { await jump(Number(key.char) - 1); return false }
  return false
}
const loop = async () => {
  while (true) {
    if (await handle(await keys.next()) === true) return 0
  }
}
const plain = async () => plain_summary(await exists(`${DATA_DIR}/current`))
const interactive = async (flags) => {
  state.flags = flags
  const opened = await keys.open().then(the_null, the_error)
  if (opened instanceof Error) return plain()
  screen.enter()
  let code = 0
  try {
    await render()
    probe()
    code = await loop()
  } finally {
    screen.restore()
    await keys.close()
  }
  return code
}

export const run = async (_argv, flags) => {
  state.flags = flags ?? {}
  if (state.flags.plain === true || !(await is_tty())) return plain()
  return interactive(state.flags)
}
