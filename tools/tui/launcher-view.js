import { DATA_DIR, HOMEPAGE_URL, terminal_size, VERSION } from '../cli/paths.js'
import { the_error } from '../../src/async.js'
import { back, createScreen, fit, padRight, paint, panel, RESET, truncate, visibleWidth, wrap } from './ansi.js'
import { detail as install_detail } from './installer.js'
import { dm_detail, sessions_detail } from './menus.js'
import { glyphs, logo, palette, tagline, wordmark } from './theme.js'
import { HELP, SERVICES, TITLES } from './launcher-config.js'
import {
  doctor_text,
  failing_count,
  installed_text,
  items_of,
  selected,
  state,
  update_text,
  version_of,
  vulkan_state,
} from './launcher-state.js'
const headline = (text) => paint(text, { color: palette.violet, bold: true })
const focus = (text) => paint(text, { color: palette.accent, bold: true })
const note = (text, width) => wrap(text ?? '', width).map((line) => paint(line, { color: palette.text }))
const kv = (label, value) =>
  paint(padRight(label, 10), { color: palette.dim }) + paint(String(value), { color: palette.text })
const center = (text, width) => `${' '.repeat(Math.max(0, Math.floor((width - visibleWidth(text)) / 2)))}${text}`
const chip = (label, tone) => paint(` ${label} `, { background: tone, color: palette.bg, bold: true })
const chips = () => {
  const parts = [chip(`v${VERSION}`, palette.accent)]
  const installed_tone = state.installed === true
    ? palette.good
    : state.installed === false
    ? palette.warn
    : palette.border
  parts.push(chip(installed_text(), installed_tone))
  const vulkan = vulkan_state()
  if (vulkan !== null) parts.push(chip(`vulkan ${vulkan}`, vulkan === 'ok' ? palette.good : palette.bad))
  if (state.doctor !== null) {
    const failing = failing_count()
    parts.push(chip(failing === 0 ? 'doctor ok' : `${failing} failing`, failing === 0 ? palette.good : palette.bad))
  }
  return parts.join(' ')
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
    focus(selected()?.label ?? ''),
    ...note(selected()?.hint, width),
    '',
    headline('STATE'),
    kv('version', VERSION),
    kv('install', installed_text()),
    kv('update', update_text()),
    kv('doctor', doctor_text()),
    kv('home', HOMEPAGE_URL),
  ],
  update: (width) => [
    headline('RELEASE'),
    kv('current', VERSION),
    kv('latest', version_of(state.update) ?? 'unknown'),
    kv('status', update_text()),
    '',
    ...note(selected()?.hint, width),
    ...(state.updateNote === '' ? [] : [paint(state.updateNote, { color: palette.warn })]),
  ],
  services: (width) => [
    headline('SYSTEMD USER UNITS'),
    '',
    ...SERVICES.slice(0, 4).flatMap((item) => [focus(item.label), ...note(item.hint, width), '']),
  ],
  install: install_detail,
  about: (width) => [
    focus('DOMINUX'),
    paint(tagline, { color: palette.dim }),
    '',
    kv('version', VERSION),
    kv('homepage', HOMEPAGE_URL),
    kv('prefix', DATA_DIR),
    '',
    ...note(
      'The launcher is plain ESM on jsrex. The server is small enough to audit: tools/, src/ and kernel/ are the whole tree. No network access happens unless you choose Update.',
      width,
    ),
    '',
    paint(`audit: verify against ${DATA_DIR}/manifest.json`, { color: palette.dim }),
  ],
  doctor: (width) => {
    const check = selected()?.check
    const head = check === undefined
      ? [
        headline('PROBES'),
        ...note('Doctor looks at the DRM nodes, the Vulkan ICDs, the input devices and the install manifest.', width),
      ]
      : [
        paint(`${check.ok ? 'PASS' : 'FAIL'} · ${check.name}`, {
          color: check.ok ? palette.good : palette.bad,
          bold: true,
        }),
        ...note(check.detail, width),
      ]
    return [
      ...head,
      '',
      kv('result', doctor_text()),
      ...(state.doctorNote === '' ? [] : [paint(state.doctorNote, { color: palette.warn })]),
    ]
  },
  sessions: (width) => sessions_detail(width, selected()),
  dm: (width) => dm_detail(width, selected()),
}
const detail_of = (width) => (DETAILS[state.view] ?? DETAILS.about)(width)
const help_rows = () =>
  HELP.map(([binding, what]) =>
    paint(padRight(binding, 12), { color: palette.accent, bold: true }) + paint(what, { color: palette.text })
  )
const fit_rows = (rows, height, width) => {
  const out = rows.slice(0, Math.max(0, height))
  while (out.length < height) out.push('')
  return out.map((row) => fit(row, width))
}
const status_line = () => {
  const message = String(state.status === '' ? selected()?.hint ?? '' : state.status).replace(/\s+/g, ' ')
  return paint(`dominux › ${state.view}`, { color: palette.violet, bold: true }) +
    `  ${paint(truncate(message, 96), { color: palette.dim })}`
}
const footer_entry = (key, label) =>
  paint(` ${key} `, { background: palette.surface, color: palette.accent, bold: true }) +
  paint(` ${label} `, { color: palette.dim })
const footer = () =>
  [
    footer_entry('↑↓', 'move'),
    footer_entry('⏎', 'select'),
    footer_entry('esc', 'back'),
    footer_entry('q', 'quit'),
    footer_entry('?', 'help'),
  ].join(
    '',
  )
const frame_line = (content, size, width, offset) => {
  const padded = padRight(' '.repeat(offset) + fit(content, width), Math.max(width, size.columns - 1))
  return `${back(palette.bg)}${padded.replace(/\x1b\[0m/g, `${RESET}${back(palette.bg)}`)}${RESET}`
}
const screen_bounds = (size) => {
  const columns = Math.max(12, Math.min(Number(size.columns) || 80, 1000))
  const rows = Math.max(6, Math.min(Number(size.rows) || 24, 500))
  const width = Math.max(12, Math.min(columns - 2, 110))
  const offset = Math.max(0, Math.floor((columns - width) / 2))
  const budget = Math.max(6, rows - 1)
  return { width, offset, budget }
}
const header_lines = (width, budget) => {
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
  return { wide, head }
}
const tail_lines = (width) => ['', fit(status_line(), width), fit(footer(), width)]
const menu_panel = (title, width, lines) =>
  panel({ width, title, lines, glyphs, border: palette.borderActive, titleColor: palette.violet })
const detail_panel = (title, width, lines) =>
  panel({ width, title, lines, glyphs, border: palette.border, titleColor: palette.accent })
const help_lines = (width) => {
  const help_width = Math.min(width, 72)
  const box = panel({
    width: help_width,
    title: 'KEYS',
    lines: help_rows(),
    glyphs,
    border: palette.borderActive,
    titleColor: palette.accent,
  })
  const pad = ' '.repeat(Math.max(0, Math.floor((width - help_width) / 2)))
  return box.map((line) => pad + line)
}
const wide_body = (width, budget, room, items, slots, titles) => {
  const [menu_title, side_title] = titles
  const menu_width = Math.floor((width - 1) * 0.46)
  const side_width = width - menu_width - 1
  const height = Math.min(room, Math.max(slots + 2, Math.floor(budget / 2)))
  const menu = menu_panel(
    menu_title,
    menu_width,
    fit_rows(menu_rows(menu_width, items, slots), height - 2, menu_width - 4),
  )
  const side = detail_panel(
    side_title,
    side_width,
    fit_rows(detail_of(side_width - 4), height - 2, side_width - 4),
  )
  return menu.map((line, index) => `${line} ${side[index]}`)
}
const narrow_body = (width, budget, head_count, tail_count, items, slots, titles) => {
  const [menu_title, side_title] = titles
  const menu = menu_panel(menu_title, width, menu_rows(width, items, slots))
  const spare = budget - head_count - menu.length - tail_count
  if (spare < 4) return menu
  const side = detail_panel(side_title, width, fit_rows(detail_of(width - 4), spare - 2, width - 4))
  return [...menu, ...side]
}
const compose = (size) => {
  const { width, offset, budget } = screen_bounds(size)
  const { wide, head } = header_lines(width, budget)
  const tail = tail_lines(width)
  const room = Math.max(3, budget - head.length - tail.length)
  const lines = [...head]
  if (state.help === true) {
    lines.push(...help_lines(width))
  } else {
    const items = items_of()
    const slots = Math.max(1, Math.min(items.length, room - 2))
    const titles = TITLES[state.view] ?? TITLES.home
    const body = wide === true
      ? wide_body(width, budget, room, items, slots, titles)
      : narrow_body(width, budget, head.length, tail.length, items, slots, titles)
    lines.push(...body)
  }
  const floor = budget - tail.length
  while (lines.length < floor) lines.push('')
  lines.push(...tail)
  return lines.slice(0, budget).map((line) => frame_line(line, size, width, offset))
}
const screen = createScreen()
let painting = Promise.resolve()
const paint_once = async () => {
  if (state.suspended === true) return
  const size = await terminal_size()
  screen.render(compose(size))
}
export const render = () => {
  painting = painting.then(paint_once, the_error)
  return painting
}
export const enter_screen = () => screen.enter()
export const exit_screen = () => screen.exit()
export const restore_screen = () => screen.restore()
