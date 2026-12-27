import { env, readFile } from 'rt:io'
import { font_candidates } from '../bar/typeface.js'
import { load_font } from '../bar/font/index.js'
import { mix, palette_of } from '../bar/theme.js'
import { draw_text, text_width } from '../bar/bitmap.js'
import { classify } from '../backend/journal.js'
import { primary_head } from '../backend/head-model.js'
import { VERSION } from '../version.js'
import { ensure_session } from 'rt:x11/server/ext/xkb-state.js'

const DISPLAY_PX = 64
const BODY_PX = 12
const LOG_PX = 10
const LOG_MAX_ROWS = 60
const MIN_LOG_ROWS = 6
const LOG_TITLE = 'BOOT LOG'
export const EMPTY_LOG = 'waiting for boot output...'
const HINT = 'Enter to unlock   Esc to cancel'
const NAVY = [13, 19, 42]
const DEFAULT_WORDMARK = Object.freeze({ title: 'dominux', tagline: 'X11  ·  DRM  ·  VULKAN' })

const TONES = Object.freeze({
  started: 'good',
  starting: 'warn',
  failed: 'bad',
  kernel: 'dim',
  plain: 'text',
})

const UNIT_PREFIX = /^(Started|Starting|Stopped|Stopping|Failed|Reloading|Restarting|Reached target)\s+(.+)$/
const TRAILING = /(\.{1,3})$/

const the_null = () => null
const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0))
const bitmap_scale = (size) => Math.max(1, Math.round(size / 8))
const is_blank = (line) => String(line ?? '').trim() === ''
const pad2 = (value) => String(value).padStart(2, '0')

const source_root = () =>
  env('DOMINUX_ROOT') ? `${env('DOMINUX_ROOT')}/share/dominux` : new URL('../../', import.meta.url).pathname

export const parse_wordmark = (html) => {
  const found = [...String(html ?? '').matchAll(/fillText\(\s*'([^']*)'/g)]
    .map((match) => match[1])
    .filter((value) => value.trim() !== '')
  return { title: found[0] ?? DEFAULT_WORDMARK.title, tagline: found[1] ?? DEFAULT_WORDMARK.tagline }
}

const load_wordmark = async () => {
  const html = await readFile(`${source_root()}/contrib/wallpaper/dominux.html`, { encoding: 'utf8' }).catch(the_null)
  return html === null ? DEFAULT_WORDMARK : parse_wordmark(html)
}

const load_font_bytes = async () => {
  for (const path of font_candidates()) {
    const bytes = await readFile(path).catch(the_null)
    if (bytes !== null && bytes.length > 0) return bytes
  }
  return null
}

const face_of = (font, size) => {
  if (font === null) return null
  return {
    size,
    width: (text, requested = size) => font.measure(String(text ?? ''), requested).width,
    draw: (frame, width, height, text, x, y, color, limit = Infinity, requested = size) => {
      const room = Math.round(limit - x)
      if (room <= 0 || text === undefined || text === null || text === '') return 0
      return font.draw(frame, { text: String(text), x, y, size: requested, color, max_width: room, width, height }).width
    },
  }
}

export const format_elapsed = (seconds) => {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(rest)}` : `${pad2(minutes)}:${pad2(rest)}`
}

export const format_uptime = (seconds) => {
  const total = Math.floor(Number(seconds) || 0)
  if (total <= 0) return 'unknown'
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  return days > 0 ? `${days}d ${pad2(hours)}:${pad2(minutes)}` : `${hours}:${pad2(minutes)}`
}

export const format_scale = (scale) => {
  const value = Number(scale) || 1
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}x`
}

const put = (frame, width, x, y, color) => {
  const at = (y * width + x) * 4
  frame[at] = color[2]
  frame[at + 1] = color[1]
  frame[at + 2] = color[0]
  frame[at + 3] = 0xff
}

const fill_rect = (frame, width, height, x, y, w, h, color) => {
  const left = Math.max(0, Math.floor(x))
  const top = Math.max(0, Math.floor(y))
  const right = Math.min(width, Math.ceil(x + w))
  const bottom = Math.min(height, Math.ceil(y + h))
  for (let row = top; row < bottom; row++) {
    for (let column = left; column < right; column++) put(frame, width, column, row, color)
  }
}

const blend_rect = (frame, width, height, x, y, w, h, color, alpha) => {
  const amount = clamp01(alpha)
  const left = Math.max(0, Math.floor(x))
  const top = Math.max(0, Math.floor(y))
  const right = Math.min(width, Math.ceil(x + w))
  const bottom = Math.min(height, Math.ceil(y + h))
  for (let row = top; row < bottom; row++) {
    for (let column = left; column < right; column++) {
      const at = (row * width + column) * 4
      frame[at] = Math.round(frame[at] * (1 - amount) + color[2] * amount)
      frame[at + 1] = Math.round(frame[at + 1] * (1 - amount) + color[1] * amount)
      frame[at + 2] = Math.round(frame[at + 2] * (1 - amount) + color[0] * amount)
      frame[at + 3] = 0xff
    }
  }
}

const gradient_rect = (frame, width, height, x, y, w, h, from, to) => {
  const left = Math.max(0, Math.floor(x))
  const top = Math.max(0, Math.floor(y))
  const right = Math.min(width, Math.ceil(x + w))
  const bottom = Math.min(height, Math.ceil(y + h))
  const span = Math.max(1, right - left - 1)
  for (let column = left; column < right; column++) {
    const color = mix(from, to, (column - left) / span)
    for (let row = top; row < bottom; row++) put(frame, width, column, row, color)
  }
}

const outline_rect = (frame, width, height, x, y, w, h, thickness, color) => {
  fill_rect(frame, width, height, x, y, w, thickness, color)
  fill_rect(frame, width, height, x, y + h - thickness, w, thickness, color)
  fill_rect(frame, width, height, x, y, thickness, h, color)
  fill_rect(frame, width, height, x + w - thickness, y, thickness, h, color)
}

const width_of = (face, text, size) =>
  face === null || face === undefined ? text_width(text, bitmap_scale(size)) : face.width(text, size)

const segment_width = (face, segments, size) =>
  segments.reduce((total, segment) => total + width_of(face, segment.text, size), 0)

const paint_text = (frame, width, height, face, text, x, y, color, size, limit = Infinity) => {
  if (text === '') return 0
  if (face === null || face === undefined) return draw_text(frame, width, height, text, x, y, bitmap_scale(size), color, limit)
  return face.draw(frame, width, height, text, x, y, color, limit, size)
}

const paint_segments = (frame, width, height, face, segments, x, y, size, limit, palette) => {
  let cursor = x
  for (const segment of segments) {
    if (segment.text !== '') paint_text(frame, width, height, face, segment.text, cursor, y, palette[segment.tone] ?? palette.text, size, limit)
    cursor += width_of(face, segment.text, size)
  }
}

const split_unit = (line) => {
  const match = UNIT_PREFIX.exec(line)
  if (match === null) return null
  const rest = match[2]
  const trailing = TRAILING.exec(rest)
  const suffix = trailing === null ? '' : trailing[1]
  const unit = suffix === '' ? rest : rest.slice(0, -suffix.length)
  if (unit === '') return null
  return { prefix: `${match[1]} `, unit, suffix }
}

export const log_tail = (lines, count = LOG_MAX_ROWS) => {
  const list = (Array.isArray(lines) ? lines : []).filter((line) => !is_blank(line))
  return list.slice(-Math.max(1, Math.floor(count)))
}

export const splash_layout = ({
  width,
  height,
  scale = 1,
  text = DEFAULT_WORDMARK,
  content = {},
  measure_display = null,
  measure_body = null,
  measure_log = null,
} = {}) => {
  const w = Math.max(1, Math.floor(width))
  const h = Math.max(1, Math.floor(height))
  const s = Math.max(0.5, Number(scale) || 1)
  const ui = (value) => Math.max(1, Math.round(value * s))
  const measure = (fn, value, size) => (fn === null || fn === undefined ? text_width(value, bitmap_scale(size)) : fn(value, size))
  const margin = Math.max(ui(8), Math.round(Math.min(w, h) * 0.016))
  const outer = { x: margin, y: margin, width: Math.max(1, w - margin * 2), height: Math.max(1, h - margin * 2) }
  const pad = Math.max(ui(10), Math.round(Math.min(w, h) * 0.018))
  const panel = {
    x: outer.x + pad,
    y: outer.y + pad,
    width: Math.max(1, outer.width - pad * 2),
    height: Math.max(1, outer.height - pad * 2),
  }

  const logSize = Math.max(8, Math.round(Math.min(panel.width * 0.018, panel.height * 0.02)))
  const bodySize = Math.max(9, Math.min(ui(BODY_PX), Math.round(panel.width * 0.016), Math.round(logSize * 1.4)))
  const lineHeight = Math.max(10, Math.round(logSize * 1.3))
  const rows = system_rows(content, w, h, s)
  const systemWidth = rows.reduce(
    (widest, row) => Math.max(widest, measure(measure_body, row.map((segment) => segment.text).join(''), bodySize)),
    0,
  )

  const markGap = ui(18)
  const columnGap = ui(24)
  const minTitle = Math.max(18, Math.round(24 * s))
  const capTitle = Math.max(minTitle, Math.min(Math.round(DISPLAY_PX * s), Math.round(panel.width * 0.34), Math.round(panel.height * 0.18)))
  const titleText = String(text?.title ?? DEFAULT_WORDMARK.title)
  const mark_of = (size) => Math.max(ui(22), Math.round(size * 0.56))
  const fits_row = (size) => mark_of(size) + markGap + measure(measure_display, titleText, size) + columnGap + systemWidth <= panel.width
  const fits_word = (size) => mark_of(size) + markGap + measure(measure_display, titleText, size) <= panel.width
  const step = Math.max(1, Math.round(2 * s))
  const search = (fit) => {
    let size = capTitle
    while (size > minTitle && !fit(size)) size -= step
    return fit(size) ? size : minTitle
  }
  let titleSize = search(fits_row)
  const stacked = !fits_row(titleSize)
  if (stacked) titleSize = search(fits_word)

  const markSize = mark_of(titleSize)
  const title = {
    x: panel.x + markSize + markGap,
    y: panel.y,
    limit: stacked ? panel.x + panel.width : panel.x + panel.width - systemWidth - columnGap,
  }
  const mark = {
    x: panel.x,
    y: panel.y,
    size: markSize,
    offset: Math.round(markSize * 0.38),
    third: Math.round(markSize * 0.74),
  }
  const taglineY = title.y + Math.round(titleSize * 1.05)
  const tagline = { x: title.x, y: taglineY }
  const metaLine = Math.max(12, Math.round(bodySize * 1.5))
  const titleBottom = taglineY + Math.round(bodySize * 1.4)
  const stackTop = taglineY + Math.round(bodySize * 1.6)
  const systemTop = stacked ? stackTop : panel.y
  const systemBottom = systemTop + rows.length * metaLine
  const headerBottom = stacked ? systemBottom : Math.max(titleBottom, systemBottom)
  const header = { x: panel.x, y: panel.y, width: panel.width, height: Math.max(1, headerBottom - panel.y) }
  const system = {
    x: panel.x,
    right: panel.x + panel.width,
    y: systemTop,
    lineHeight: metaLine,
    stacked,
    rows,
    width: systemWidth,
  }

  const gap = Math.max(ui(8), Math.round(h * 0.012))
  const barHeight = Math.max(3, ui(5))
  const labelGap = ui(8)
  const labelHeight = Math.round(bodySize * 1.7)
  const footerGap = ui(6)
  const progressSpan = labelGap + labelHeight + barHeight + footerGap + bodySize
  const logTop = panel.y + header.height + gap
  const maxLogPanelHeight = Math.max(lineHeight + ui(8), panel.y + panel.height - logTop - progressSpan)
  const panelPad = ui(10)
  const chrome = panelPad * 2 + Math.round(bodySize * 1.2) + ui(6)
  const capacity = Math.max(1, Math.floor((maxLogPanelHeight - chrome) / lineHeight))
  const maxRows = Math.min(LOG_MAX_ROWS, capacity)
  const tail = log_tail(content.lines, maxRows)
  const usedRows = Math.max(1, tail.length)
  const lines = Math.max(Math.min(MIN_LOG_ROWS, maxRows), Math.min(maxRows, usedRows))
  const logPanelHeight = Math.min(maxLogPanelHeight, chrome + lines * lineHeight)
  const logPanel = { x: panel.x, y: logTop, width: panel.width, height: Math.max(1, logPanelHeight) }
  const logTitle = { x: logPanel.x + panelPad, y: logPanel.y + panelPad }
  const ruleY = logTitle.y + Math.round(bodySize * 1.2)
  const rowsTop = ruleY + ui(6)
  const rowsBottom = logPanel.y + logPanel.height - panelPad
  const visible = Math.max(1, Math.min(lines, Math.floor((rowsBottom - rowsTop) / lineHeight)))
  const pointer = Math.max(5, Math.round(logSize * 0.55))
  const gutter = Math.max(ui(24), measure(measure_log, '000', logSize) + ui(4))
  const log = {
    x: logPanel.x + panelPad,
    y: rowsTop,
    right: logPanel.x + logPanel.width - panelPad,
    bottom: rowsBottom,
    lineHeight,
    lines: visible,
    maxLines: capacity,
    chrome,
    textX: logPanel.x + panelPad + pointer + gutter + Math.round(logSize * 0.5),
    pointer,
    gutter,
  }
  const labelY = logPanel.y + logPanel.height + labelGap
  const bar = { x: panel.x, y: labelY + labelHeight, width: panel.width, height: barHeight }
  const footerTop = bar.y + bar.height + footerGap
  const promptWidth = Math.min(panel.width - ui(16), Math.max(240, Math.round(logPanel.width * 0.52)))
  const promptHeight = Math.min(logPanel.height - ui(16), Math.max(120, Math.round(logPanel.height * 0.34)))
  return {
    width: w,
    height: h,
    scale: s,
    ui,
    content: outer,
    panel,
    titleSize,
    bodySize,
    logSize,
    header,
    mark,
    title,
    tagline,
    system,
    logPanel,
    logTitle,
    ruleY,
    log,
    bar,
    label: { x: panel.x, y: labelY, right: panel.x + panel.width },
    elapsed: { right: panel.x + panel.width, y: labelY },
    footer: { x: panel.x, y: footerTop },
    prompt: {
      x: logPanel.x + Math.round((logPanel.width - promptWidth) / 2),
      y: logPanel.y + Math.round((logPanel.height - promptHeight) / 2),
      width: promptWidth,
      height: promptHeight,
      pad: panelPad,
    },
    hint: { x: panel.x, y: labelY },
  }
}

const radial_glow = (frame, width, height, cx, cy, radius, color, strength) => {
  const r = Math.max(1, radius)
  const left = Math.max(0, Math.floor(cx - r))
  const right = Math.min(width, Math.ceil(cx + r))
  const top = Math.max(0, Math.floor(cy - r))
  const bottom = Math.min(height, Math.ceil(cy + r))
  for (let y = top; y < bottom; y++) {
    const dy = (y - cy) / r
    for (let x = left; x < right; x++) {
      const dx = (x - cx) / r
      const distance = dx * dx + dy * dy
      if (distance >= 1) continue
      const falloff = (1 - distance) * (1 - distance)
      const amount = strength * falloff
      const at = (y * width + x) * 4
      frame[at] = Math.min(255, frame[at] + color[2] * amount)
      frame[at + 1] = Math.min(255, frame[at + 1] + color[1] * amount)
      frame[at + 2] = Math.min(255, frame[at + 2] + color[0] * amount)
    }
  }
}

const build_background = (width, height, palette) => {
  const frame = new Uint8Array(width * height * 4)
  const bottom = mix(palette.bg, NAVY, 0.65)
  for (let y = 0; y < height; y++) {
    const dy = height <= 1 ? 0 : (y / (height - 1) - 0.5) * 2
    const fade = 1 - 0.18 * Math.min(1, dy * dy)
    const color = mix(palette.bg, bottom, height <= 1 ? 0 : y / (height - 1)).map((value) => Math.round(value * fade))
    for (let x = 0; x < width; x++) put(frame, width, x, y, color)
  }
  radial_glow(frame, width, height, width * 0.28, height * 0.1, width * 0.42, palette.accent, 0.16)
  radial_glow(frame, width, height, width * 0.86, height * 0.92, width * 0.3, palette.violet, 0.13)
  return frame
}

const title_runs = (layout, text) => {
  const limit = layout.panel.x + layout.panel.width
  return [
    { id: 'title', face: 'display', tone: 'text', text: text.title, x: layout.title.x, y: layout.title.y, size: layout.titleSize, limit: layout.title.limit },
    { id: 'tagline', face: 'body', tone: 'dim', text: text.tagline, x: layout.tagline.x, y: layout.tagline.y, size: layout.bodySize, limit },
  ]
}

const system_rows = (content, width, height, scale) => {
  const state = String(content.state || content.mode || 'boot')
  const state_label = content.mode === 'console' || content.mode === 'kmsg' ? 'SOURCE' : 'SYSTEMD'
  return [
    [{ text: 'HOST ', tone: 'dim' }, { text: String(content.host || 'unknown'), tone: 'text' }],
    [{ text: 'KERNEL ', tone: 'dim' }, { text: String(content.kernel || 'unknown'), tone: 'text' }],
    [{ text: 'UPTIME ', tone: 'dim' }, { text: format_uptime(content.uptime), tone: 'text' }],
    [{ text: 'MODE ', tone: 'dim' }, { text: `${width}×${height} @ ${format_scale(scale)}`, tone: 'text' }],
    [{ text: `${state_label} `, tone: 'dim' }, { text: state, tone: state === 'degraded' ? 'warn' : 'text' }],
  ]
}

const system_runs = (layout) => layout.system.rows.map((row, index) => ({
  id: `system:${index}`,
  face: 'body',
  tone: 'text',
  text: '',
  segments: row,
  ...(layout.system.stacked ? { x: layout.panel.x } : { right: layout.system.right }),
  y: layout.system.y + index * layout.system.lineHeight,
  size: layout.bodySize,
  limit: layout.system.right,
}))

const panel_runs = (layout, content) => [
  { id: 'log-title', face: 'body', tone: 'accent', text: LOG_TITLE, x: layout.logTitle.x, y: layout.logTitle.y, size: layout.bodySize, limit: layout.log.right },
  { id: 'log-mode', face: 'body', tone: 'text', text: String(content.mode || 'boot').toUpperCase(), right: layout.log.right, y: layout.logTitle.y, size: layout.bodySize, limit: layout.log.right },
]

const line_runs = (layout, line, index, top) => {
  const tone = TONES[classify(line)] ?? 'text'
  const parts = split_unit(line)
  const segments = parts === null
    ? [{ text: line, tone }]
    : [
        { text: parts.prefix, tone },
        { text: parts.unit, tone: 'accent' },
        { text: parts.suffix, tone },
      ].filter((segment) => segment.text !== '')
  return {
    id: `log:${index}`,
    line,
    face: 'log',
    tone,
    text: line,
    segments,
    x: layout.log.textX,
    y: top,
    size: layout.logSize,
    limit: layout.log.right,
  }
}

const log_runs = (layout, lines) => {
  const tail = log_tail(lines, layout.log.lines)
  if (tail.length === 0) {
    const y = layout.log.y + Math.round((layout.log.bottom - layout.log.y - layout.logSize) / 2)
    return [{
      id: 'log:empty',
      face: 'log',
      tone: 'dim',
      text: EMPTY_LOG,
      x: layout.log.x,
      y,
      size: layout.logSize,
      limit: layout.log.right,
    }]
  }
  return tail.flatMap((line, index) => {
    const top = layout.log.y + index * layout.log.lineHeight + Math.max(0, Math.round((layout.log.lineHeight - layout.logSize) / 2))
    const gutter = String(index + 1).padStart(3, '0')
    return [
      { id: `log:${index}:gutter`, face: 'log', tone: 'dim', text: gutter, x: layout.log.x + layout.log.pointer, y: top, size: layout.logSize, limit: layout.log.right },
      line_runs(layout, line, index, top),
    ]
  })
}

const progress_runs = (layout, content) => {
  const label = String(content.current || content.label || EMPTY_LOG)
  const tone = TONES[classify(label)] ?? 'text'
  const percent = Math.round(clamp01(content.progress) * 100)
  return [
    { id: 'label', face: 'body', tone, text: label, x: layout.label.x, y: layout.label.y, size: layout.bodySize, limit: layout.label.right - layout.ui(150) },
    {
      id: 'elapsed',
      face: 'body',
      tone: 'dim',
      text: '',
      segments: [{ text: `T+${format_elapsed(content.elapsed)}`, tone: 'dim' }, { text: `  ${percent}%`, tone: 'accent' }],
      right: layout.elapsed.right,
      y: layout.elapsed.y,
      size: layout.bodySize,
      limit: layout.elapsed.right,
    },
  ]
}

const footer_runs = (layout, content) => [{
  id: 'footer',
  face: 'body',
  tone: 'dim',
  text: `dominux ${VERSION} · ${layout.width}×${layout.height} @ ${format_scale(layout.scale)} · ${String(content.state || content.mode || 'boot')}`,
  x: layout.footer.x,
  y: layout.footer.y,
  size: layout.bodySize,
  limit: layout.panel.x + layout.panel.width,
}]

const prompt_runs = (layout, content) => {
  const box = layout.prompt
  const size = layout.bodySize
  const masked = content.masked === '' ? '_' : content.masked
  const limit = box.x + box.width - box.pad
  return [
    { id: 'prompt-tag', face: 'body', tone: 'accent', text: 'AUTHENTICATION', x: box.x + box.pad, y: box.y + box.pad, size, limit },
    { id: 'prompt', face: 'body', tone: 'text', text: content.message, x: box.x + box.pad, y: box.y + box.pad + Math.round(size * 2), size, limit },
    { id: 'masked', face: 'body', tone: 'accent', text: masked, x: box.x + box.pad, y: box.y + box.pad + Math.round(size * 3.6), size, limit },
    { id: 'hint', face: 'body', tone: 'dim', text: HINT, x: box.x + box.pad, y: box.y + box.height - box.pad - size, size, limit },
  ]
}

export const splash_runs = ({ width, height, scale = 1, content = {}, text = DEFAULT_WORDMARK, faces = {} }) => {
  const measure_display = faces.display === null || faces.display === undefined ? null : (value, size) => faces.display.width(value, size)
  const measure_body = faces.body === null || faces.body === undefined ? null : (value, size) => faces.body.width(value, size)
  const measure_log = faces.log === null || faces.log === undefined ? null : (value, size) => faces.log.width(value, size)
  const layout = splash_layout({ width, height, scale, text, content, measure_display, measure_body, measure_log })
  const runs = [
    ...title_runs(layout, text),
    ...system_runs(layout, content),
    ...panel_runs(layout, content),
    ...log_runs(layout, content.lines),
    ...progress_runs(layout, content),
    ...footer_runs(layout, content),
  ]
  if (content.message !== null && content.message !== undefined) runs.push(...prompt_runs(layout, content))
  return { layout, runs }
}

const draw_mark = (frame, width, height, layout, palette) => {
  const { x, y, size, offset, third } = layout.mark
  const thickness = Math.max(2, layout.ui(1.5))
  outline_rect(frame, width, height, x, y, size, size, thickness, palette.accent)
  outline_rect(frame, width, height, x + offset, y + offset, size, size, thickness, palette.violet)
  outline_rect(frame, width, height, x + third, y + third, Math.round(size * 0.5), Math.round(size * 0.5), thickness, palette.accent)
}

const draw_panel = (frame, width, height, layout, palette) => {
  const panel = layout.logPanel
  fill_rect(frame, width, height, panel.x, panel.y, panel.width, panel.height, palette.panel)
  outline_rect(frame, width, height, panel.x, panel.y, panel.width, panel.height, 1, palette.border)
  gradient_rect(frame, width, height, layout.logTitle.x, layout.ruleY, layout.log.right - layout.logTitle.x, Math.max(1, layout.ui(1)), palette.accent, palette.violet)
  blend_rect(frame, width, height, layout.panel.x, layout.header.y + layout.header.height, layout.panel.width, Math.max(1, layout.ui(1)), palette.accent, 0.32)
}

const draw_progress = (frame, width, height, layout, palette, progress) => {
  const bar = layout.bar
  fill_rect(frame, width, height, bar.x, bar.y, bar.width, bar.height, palette.border)
  const filled = Math.round(bar.width * clamp01(progress))
  if (filled > 0) gradient_rect(frame, width, height, bar.x, bar.y, filled, bar.height, palette.accent, palette.violet)
  if (filled > 0 && filled < bar.width) fill_rect(frame, width, height, bar.x + filled, bar.y, Math.max(1, layout.ui(1)), bar.height, palette.text)
}

const draw_prompt = (frame, width, height, layout, palette) => {
  const box = layout.prompt
  blend_rect(frame, width, height, 0, 0, width, height, palette.bg, 0.42)
  fill_rect(frame, width, height, box.x, box.y, box.width, box.height, mix(palette.panel, palette.bg, 0.1))
  outline_rect(frame, width, height, box.x, box.y, box.width, box.height, Math.max(1, layout.ui(1)), palette.border)
  gradient_rect(frame, width, height, box.x, box.y, box.width, Math.max(2, layout.ui(2)), palette.accent, palette.violet)
}

const draw_highlight = (frame, width, height, layout, palette, count) => {
  if (count <= 0) return
  const index = count - 1
  const top = layout.log.y + index * layout.log.lineHeight
  blend_rect(frame, width, height, layout.log.x, top, layout.log.right - layout.log.x, layout.log.lineHeight, palette.accent, 0.1)
  const size = Math.max(4, layout.ui(5))
  const y = top + Math.round((layout.log.lineHeight - size) / 2)
  for (let row = 0; row < size; row++) {
    const half = Math.abs(row - (size - 1) / 2)
    const run = Math.max(1, Math.round(size * (1 - half / (size / 2))))
    fill_rect(frame, width, height, layout.log.x, y + row, run, 1, palette.accent)
  }
}

const position_of = (face, run, segments) => {
  if (segments !== null && run.right !== undefined) return Math.max(0, Math.round(run.right - segment_width(face, segments, run.size)))
  if (run.center !== undefined) return Math.max(0, Math.round(run.center - width_of(face, run.text, run.size) / 2))
  if (run.right !== undefined) return Math.max(0, Math.round(run.right - width_of(face, run.text, run.size)))
  return Math.round(run.x)
}

const draw_run = (frame, width, height, faces, palette, run) => {
  const face = faces[run.face] ?? null
  const segments = run.segments === undefined ? null : run.segments
  const start = position_of(face, run, segments)
  if (segments === null) {
    paint_text(frame, width, height, face, run.text, start, run.y, palette[run.tone] ?? palette.text, run.size, run.limit)
    return null
  }
  paint_segments(frame, width, height, face, segments, start, run.y, run.size, run.limit, palette)
  return null
}

const is_prompt_run = (run) => run.id.startsWith('prompt') || run.id === 'masked' || run.id === 'hint'

const render_frame = (frame, width, height, scale, content, faces, palette, text, background) => {
  frame.set(background)
  const drawn = splash_runs({ width, height, scale, content, text, faces })
  draw_mark(frame, width, height, drawn.layout, palette)
  draw_panel(frame, width, height, drawn.layout, palette)
  draw_highlight(frame, width, height, drawn.layout, palette, log_tail(content.lines, drawn.layout.log.lines).length)
  draw_progress(frame, width, height, drawn.layout, palette, content.progress)
  for (const run of drawn.runs) if (!is_prompt_run(run)) draw_run(frame, width, height, faces, palette, run)
  if (content.message !== null && content.message !== undefined) {
    draw_prompt(frame, width, height, drawn.layout, palette)
    for (const run of drawn.runs) if (is_prompt_run(run)) draw_run(frame, width, height, faces, palette, run)
  }
  return null
}

const primary_bounds = (state) => {
  const head = primary_head(state?.backend)
  if (head !== null && head !== undefined && head.width > 0 && head.height > 0) {
    return { width: head.width, height: head.height }
  }
  return { width: state?.screen?.width ?? 0, height: state?.screen?.height ?? 0 }
}

const view_of = (state) => {
  const { width, height } = primary_bounds(state)
  const scale = state?.view?.active === true
    ? Number(state.view.scale) || 1
    : (Number(state?.scale?.milli ?? 1000) || 1000) / 1000
  return { width, height, scale }
}

const key_state_mask = (keyboard) => {
  if (keyboard === null || keyboard === undefined) return 0
  const base = (keyboard.shift ? 0x01 : 0) | (keyboard.lock ? 0x02 : 0) | (keyboard.control ? 0x04 : 0) |
    (keyboard.mod1 ? 0x08 : 0) | (keyboard.mod2 ? 0x10 : 0) | (keyboard.mod3 ? 0x20 : 0) |
    (keyboard.mod4 ? 0x40 : 0) | (keyboard.mod5 ? 0x80 : 0)
  return (base | ((keyboard.latchedMods ?? 0) & 0xff) | ((keyboard.lockedMods ?? 0) & 0xff)) & 0xff
}

const key_payload = (state, keycode, pressed) => {
  const keyboard = state.input?.keyboard
  const session = ensure_session(state)
  const keyval = session.keysym !== undefined ? session.keysym(keycode) : 0
  const text = pressed && session.text !== undefined ? session.text(keycode) : ''
  return {
    keycode, pressed, shift: keyboard?.shift === true,
    state: key_state_mask(keyboard), keyval, text,
  }
}

export const install_key_capture = (state, splash) => {
  const input = state?.input
  if (input === null || input === undefined) return null
  const real = input.keysDown
  if (real === null || real === undefined) return null
  const keys = {
    add: (keycode) => {
      if (splash.captures_keys() !== true) {
        real.add(keycode)
        return keys
      }
      real.delete(keycode)
      splash.handle_key(key_payload(state, keycode, true))
      return keys
    },
    delete: (keycode) => {
      if (splash.captures_keys() !== true) return real.delete(keycode)
      real.delete(keycode)
      splash.handle_key(key_payload(state, keycode, false))
      return true
    },
    has: (keycode) => real.has(keycode),
    clear: () => real.clear(),
    values: () => real.values(),
    [Symbol.iterator]: () => real[Symbol.iterator](),
    get size() {
      return real.size
    },
  }
  input.keysDown = keys
  return keys
}

export const load_splash_assets = async (assets = {}) => {
  const scale = Math.max(0.5, Number(assets.scale) || 1)
  const bytes = await load_font_bytes()
  const font = bytes === null ? null : load_font(bytes)
  const usable = font instanceof Error ? null : font
  return {
    ...assets,
    text: assets.text ?? await load_wordmark(),
    display: assets.display !== undefined ? assets.display : face_of(usable, Math.round(DISPLAY_PX * scale)),
    body: assets.body !== undefined ? assets.body : face_of(usable, Math.round(BODY_PX * scale)),
    log: assets.log !== undefined ? assets.log : face_of(usable, Math.round(LOG_PX * scale)),
  }
}

const content_of = (boot, askpass, width, height, scale) => {
  const snapshot = boot?.snapshot?.() ?? null
  return {
    lines: Array.isArray(snapshot?.lines) ? snapshot.lines : [],
    seq: Number(snapshot?.seq ?? snapshot?.lines?.length ?? 0) || 0,
    progress: clamp01(snapshot?.progress ?? 0),
    label: String(snapshot?.label ?? ''),
    current: String(snapshot?.current ?? snapshot?.label ?? ''),
    state: String(snapshot?.state ?? ''),
    mode: String(snapshot?.mode ?? ''),
    elapsed: Number(snapshot?.elapsed ?? 0) || 0,
    uptime: Number(snapshot?.uptime ?? 0) || 0,
    host: String(snapshot?.host ?? ''),
    kernel: String(snapshot?.kernel ?? ''),
    width,
    height,
    scale,
    message: askpass?.message ?? null,
    masked: askpass?.masked ?? '',
  }
}

const key_of = (content, dismissed) => [
  content.seq,
  Math.round(content.progress * 1000),
  content.current,
  content.label,
  Math.floor(content.elapsed),
  Math.floor(content.uptime),
  content.host,
  content.kernel,
  content.state,
  content.mode,
  content.message ?? '',
  content.masked.length,
  dismissed ? 'x' : 'o',
].join('|')

export const create_splash = ({ state = {}, assets = {} } = {}) => {
  const view = view_of(state)
  const width = Math.max(1, Math.floor(assets.width ?? view.width))
  const height = Math.max(1, Math.floor(assets.height ?? view.height))
  const scale = Math.max(0.5, Number(assets.scale ?? view.scale) || 1)
  const palette = assets.palette ?? palette_of(state?.config?.theme ?? {})
  const text = assets.text ?? DEFAULT_WORDMARK
  const faces = { display: assets.display ?? null, body: assets.body ?? null, log: assets.log ?? null }
  const boot = assets.boot ?? state.boot ?? null
  const askpass = assets.askpass ?? state.askpass ?? null
  const on_tick = assets.on_tick ?? null
  const on_dismiss = assets.on_dismiss ?? null
  let dismissed = false
  let reason = null
  let version = 'initial'
  let model = content_of(boot, askpass, width, height, scale)
  let cached = null
  let background = null

  const dismiss = (why = 'dismissed') => {
    if (dismissed === true) return true
    dismissed = true
    reason = why
    version = 'dismissed'
    askpass?.dismiss?.()
    boot?.dismiss?.(why)
    on_dismiss?.(why)
    return true
  }

  const tick = (t = Date.now()) => {
    if (dismissed === false && boot?.dismissed === true) dismiss('ready')
    if (dismissed === true) {
      version = 'dismissed'
      return version
    }
    boot?.update?.(t)
    on_tick?.(t)
    askpass?.poll?.(t)
    model = content_of(boot, askpass, width, height, scale)
    version = key_of(model, dismissed)
    return version
  }

  const frame = (t = Date.now()) => {
    tick(t)
    if (dismissed === true) return null
    if (cached !== null && cached.version === version) return cached
    if (background === null) background = build_background(width, height, palette)
    const pixels = new Uint8Array(width * height * 4)
    render_frame(pixels, width, height, scale, model, faces, palette, text, background)
    cached = { width, height, pixels, version }
    return cached
  }

  const handle_key = (key) => {
    if (dismissed === true || askpass?.active !== true) return false
    return askpass.handle_key(key) === true
  }

  return {
    frame,
    tick,
    handle_key,
    prompt: () => askpass?.message ?? null,
    dismiss,
    captures_keys: () => askpass?.active === true,
    get active() {
      return dismissed === false
    },
    get dismissed() {
      return dismissed
    },
    get reason() {
      return reason
    },
    get version() {
      return version
    },
  }
}
