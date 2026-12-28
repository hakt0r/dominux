import { text_width } from '../../bar/bitmap.js'
import { is_blank } from '../text.js'
export const DISPLAY_PX = 64, BODY_PX = 12, LOG_PX = 10
const LOG_MAX_ROWS = 60, MIN_LOG_ROWS = 6
export const LOG_TITLE = 'BOOT LOG'
export const EMPTY_LOG = 'waiting for boot output...'
export const HINT = 'Enter to unlock   Esc to cancel', NAVY = [13, 19, 42]
export const DEFAULT_WORDMARK = Object.freeze({ title: 'dominux', tagline: 'X11  ·  DRM  ·  VULKAN' })
export const bitmap_scale = (size) => Math.max(1, Math.round(size / 8))
const pad2 = (value) => String(value).padStart(2, '0')
export const parse_wordmark = (html) => {
  const found = [...String(html ?? '').matchAll(/fillText\(\s*'([^']*)'/g)]
    .map((match) => match[1]).filter((value) => value.trim() !== '')
  return { title: found[0] ?? DEFAULT_WORDMARK.title, tagline: found[1] ?? DEFAULT_WORDMARK.tagline }
}
export const format_elapsed = (seconds) => {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60), rest = total % 60
  return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(rest)}` : `${pad2(minutes)}:${pad2(rest)}`
}
const format_uptime = (seconds) => {
  const total = Math.floor(Number(seconds) || 0)
  if (total <= 0) return 'unknown'
  const days = Math.floor(total / 86400), hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  return days > 0 ? `${days}d ${pad2(hours)}:${pad2(minutes)}` : `${hours}:${pad2(minutes)}`
}
export const format_scale = (scale) => {
  const value = Number(scale) || 1
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}x`
}
export const log_tail = (lines, count = LOG_MAX_ROWS) => {
  const list = (Array.isArray(lines) ? lines : []).filter((line) => !is_blank(line))
  return list.slice(-Math.max(1, Math.floor(count)))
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
export const splash_layout = (
  {
    width,
    height,
    scale = 1,
    text = DEFAULT_WORDMARK,
    content = {},
    measure_display = null,
    measure_body = null,
    measure_log = null,
  } = {},
) => {
  const w = Math.max(1, Math.floor(width)), h = Math.max(1, Math.floor(height)), s = Math.max(0.5, Number(scale) || 1)
  const ui = (value) => Math.max(1, Math.round(value * s))
  const measure = (fn, value, size) => (fn == null ? text_width(value, bitmap_scale(size)) : fn(value, size))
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
  const lineHeight = Math.max(10, Math.round(logSize * 1.3)), rows = system_rows(content, w, h, s)
  const systemWidth = rows.reduce(
    (widest, row) => Math.max(widest, measure(measure_body, row.map((segment) => segment.text).join(''), bodySize)),
    0,
  )
  const markGap = ui(18), columnGap = ui(24), minTitle = Math.max(18, Math.round(24 * s))
  const capTitle = Math.max(
    minTitle,
    Math.min(Math.round(DISPLAY_PX * s), Math.round(panel.width * 0.34), Math.round(panel.height * 0.18)),
  )
  const titleText = String(text?.title ?? DEFAULT_WORDMARK.title)
  const mark_of = (size) => Math.max(ui(22), Math.round(size * 0.56))
  const fits_row = (size) =>
    mark_of(size) + markGap + measure(measure_display, titleText, size) + columnGap + systemWidth <= panel.width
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
  const taglineY = title.y + Math.round(titleSize * 1.05), tagline = { x: title.x, y: taglineY }
  const metaLine = Math.max(12, Math.round(bodySize * 1.5)), titleBottom = taglineY + Math.round(bodySize * 1.4)
  const stackTop = taglineY + Math.round(bodySize * 1.6), systemTop = stacked ? stackTop : panel.y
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
  const gap = Math.max(ui(8), Math.round(h * 0.012)), barHeight = Math.max(3, ui(5))
  const labelGap = ui(8), labelHeight = Math.round(bodySize * 1.7), footerGap = ui(6)
  const progressSpan = labelGap + labelHeight + barHeight + footerGap + bodySize, logTop = panel.y + header.height + gap
  const maxLogPanelHeight = Math.max(lineHeight + ui(8), panel.y + panel.height - logTop - progressSpan)
  const panelPad = ui(10), chrome = panelPad * 2 + Math.round(bodySize * 1.2) + ui(6)
  const capacity = Math.max(1, Math.floor((maxLogPanelHeight - chrome) / lineHeight))
  const maxRows = Math.min(LOG_MAX_ROWS, capacity), tail = log_tail(content.lines, maxRows)
  const usedRows = Math.max(1, tail.length)
  const lines = Math.max(Math.min(MIN_LOG_ROWS, maxRows), Math.min(maxRows, usedRows))
  const logPanelHeight = Math.min(maxLogPanelHeight, chrome + lines * lineHeight)
  const logPanel = { x: panel.x, y: logTop, width: panel.width, height: Math.max(1, logPanelHeight) }
  const logTitle = { x: logPanel.x + panelPad, y: logPanel.y + panelPad }
  const ruleY = logTitle.y + Math.round(bodySize * 1.2), rowsTop = ruleY + ui(6)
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
