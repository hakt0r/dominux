// kit — the minimal UI kit shared by every tray menu. It renders a menu model
// (`provider.js`) to one self-contained HTML document; the popup host only has
// to load the string and forward page messages back to the runtime.

import { clamp_milli } from '../display.js'
import { DEFAULT_THEME } from '../bar/theme.js'

export const FONT_STACK = "'SauceCodePro Nerd Font Mono', 'Sauce Code Pro NFM', monospace"

const BASE = Object.freeze({ pad: 8, header: 44, row: 34, section_pad: 8, footer: 26, width: 320, font: 12.5 })

export const MENU_PAD = BASE.pad
export const HEADER_HEIGHT = BASE.header

export const menu_metrics = (milli = 1000) => {
  const ratio = clamp_milli(milli) / 1000
  const at = (value) => Math.round(value * ratio)
  return Object.freeze({
    ratio,
    pad: at(BASE.pad),
    header: at(BASE.header),
    row: at(BASE.row),
    section_pad: at(BASE.section_pad),
    footer: at(BASE.footer),
    width: at(BASE.width),
    font: at(BASE.font),
  })
}

const ESCAPES = Object.freeze({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })

export const escape_html = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ESCAPES[character])

const attributes = (pairs) =>
  Object.entries(pairs)
    .filter(([, value]) => value !== null && value !== undefined && value !== false)
    .map(([name, value]) => (value === true ? name : `${name}="${escape_html(value)}"`))
    .join(' ')

const icon_html = (glyph) => (glyph === '' ? '' : `<span class="ico">${escape_html(glyph)}</span>`)

const text_html = (label, detail) => {
  const lines = [`<span class="lb">${escape_html(label)}</span>`]
  if (detail !== '') lines.push(`<span class="dt">${escape_html(detail)}</span>`)
  return `<span class="txt">${lines.join('')}</span>`
}

const marker_html = (entry) => {
  switch (entry.kind) {
    case 'radio':
      return `<span class="mk radio" data-on="${entry.checked === true}"></span>`
    case 'toggle':
      return `<span class="mk switch" data-on="${entry.checked === true}"><i></i></span>`
    default:
      return ''
  }
}

const meter_html = (entry) => {
  if (entry.kind !== 'meter') return ''
  const percent = Math.round((entry.value ?? 0) * 100)
  return `<span class="track"><i style="width:${percent}%"></i></span>`
}

const trailing_html = (entry) => (entry.trailing === '' ? '' : `<span class="tr">${escape_html(entry.trailing)}</span>`)

const item_html = (entry) => {
  const classes = ['row', `kind-${entry.kind}`, `tone-${entry.tone}`]
  if (entry.checked === true) classes.push('is-on')
  if (entry.disabled) classes.push('is-off')
  const inner = [
    icon_html(entry.icon),
    text_html(entry.label, entry.detail),
    meter_html(entry),
    trailing_html(entry),
    marker_html(entry),
  ].join('')
  if (entry.kind === 'label' || entry.kind === 'meter' || entry.action === '') {
    return `<div class="${classes.join(' ')}">${inner}</div>`
  }
  return `<button type="button" class="${classes.join(' ')}" data-action="${escape_html(entry.action)}"${attributes({
    disabled: entry.disabled,
    'aria-checked': entry.checked,
  })}>${inner}</button>`
}

const section_html = (entry) =>
  `<section>${entry.title === '' ? '' : `<h2>${escape_html(entry.title)}</h2>`}${entry.items.map(item_html).join('')}</section>`

const header_html = (model) =>
  `<header>${icon_html(model.icon)}${text_html(model.title, model.subtitle)}<button type="button" class="close" data-action="__dismiss" aria-label="Close">✕</button></header>`

const footer_html = (model) =>
  `<footer><span>${escape_html(model.footer === '' ? 'click to toggle' : model.footer)}</span><span class="hint">esc</span></footer>`

export const render_menu = (model) =>
  `<div class="menu" role="menu">${header_html(model)}<main>${model.sections.map(section_html).join('')}</main>${model.footer === '' ? '' : footer_html(model)}</div>`

const theme_vars = (theme) =>
  Object.entries({ ...DEFAULT_THEME, ...theme })
    .map(([name, value]) => `--${name}:${escape_html(value)};`)
    .join('')

const style = (theme, metrics) => {
  const px = (value) => Math.round(value * metrics.ratio)
  return `
:root{${theme_vars(theme)}--font:${FONT_STACK};--w:${metrics.width}px}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:transparent;overflow:hidden}
body{font-family:var(--font);font-size:${metrics.font}px;line-height:1.35;color:var(--text);-webkit-font-smoothing:antialiased}
.menu{width:var(--w);background:var(--panel);border:1px solid var(--border);border-radius:${px(10)}px;box-shadow:0 ${px(14)}px ${px(34)}px rgba(0,0,0,.55);overflow:hidden;animation:rise 120ms ease-out}
@keyframes rise{from{opacity:0;transform:translateY(-${px(4)}px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.menu{animation:none}}
header{display:flex;align-items:center;gap:${px(8)}px;height:${metrics.header}px;padding:0 ${px(10)}px;border-bottom:1px solid var(--border);background:linear-gradient(180deg,rgba(255,255,255,.03),transparent)}
header .txt{align-items:flex-start}
header .lb{font-weight:700;letter-spacing:.02em}
header .dt{font-size:${px(11)}px}
.close{margin-left:auto;width:${px(20)}px;height:${px(20)}px;border:0;border-radius:${px(5)}px;background:transparent;color:var(--dim);font-size:${px(11)}px;cursor:pointer}
.close:hover{background:rgba(255,255,255,.07);color:var(--text)}
main{display:flex;flex-direction:column;padding:${px(6)}px ${px(6)}px ${px(4)}px}
section{display:flex;flex-direction:column;gap:${px(2)}px;padding:${px(2)}px 0}
section+section{border-top:1px solid var(--border);margin-top:${px(4)}px;padding-top:${px(6)}px}
h2{margin:${px(2)}px ${px(8)}px ${px(4)}px;font-size:${px(10)}px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--dim)}
.row{display:flex;align-items:center;gap:${px(9)}px;width:100%;min-height:${metrics.row}px;padding:${px(5)}px ${px(8)}px;border:0;border-radius:${px(7)}px;background:transparent;color:var(--text);font:inherit;text-align:left;cursor:default}
button.row{cursor:pointer}
button.row:hover:not(.is-off),button.row.hover:not(.is-off),button.row:focus-visible{background:rgba(255,255,255,.06);outline:none}
button.row:focus-visible{box-shadow:inset 0 0 0 1px var(--accent)}
.row.is-off{opacity:.45}
.ico{width:${px(16)}px;text-align:center;color:var(--dim);font-size:${px(14)}px;line-height:1}
.tone-accent .ico{color:var(--accent)}.tone-good .ico{color:var(--good)}.tone-warn .ico{color:var(--warn)}
.tone-bad .ico{color:var(--bad)}.tone-violet .ico{color:var(--violet)}
.txt{display:flex;flex-direction:column;min-width:0;flex:1}
.lb{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dt{color:var(--dim);font-size:${px(11)}px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tr{color:var(--dim);font-size:${px(11)}px;font-variant-numeric:tabular-nums;white-space:nowrap}
.tone-good .tr{color:var(--good)}.tone-warn .tr{color:var(--warn)}.tone-bad .tr{color:var(--bad)}
.track{width:${px(52)}px;height:${px(4)}px;border-radius:${px(2)}px;background:rgba(255,255,255,.09);overflow:hidden;flex:none}
.track i{display:block;height:100%;background:var(--accent);border-radius:${px(2)}px}
.tone-good .track i{background:var(--good)}.tone-warn .track i{background:var(--warn)}.tone-bad .track i{background:var(--bad)}
.mk.radio,.mk.switch{width:${px(15)}px;height:${px(15)}px;border-radius:50%;border:${px(1.5)}px solid var(--border);flex:none;position:relative}
.mk.radio[data-on="true"]{border-color:var(--accent)}
.mk.radio[data-on="true"]::after{content:"";position:absolute;inset:${px(3)}px;border-radius:50%;background:var(--accent)}
.mk.switch{width:${px(26)}px;height:${px(15)}px;border-radius:${px(8)}px;transition:background 120ms}
.mk.switch i{position:absolute;top:${px(2)}px;left:${px(2)}px;width:${px(9)}px;height:${px(9)}px;border-radius:50%;background:var(--dim);transition:transform 120ms,background 120ms}
.mk.switch[data-on="true"]{background:rgba(34,211,238,.22);border-color:var(--accent)}
.mk.switch[data-on="true"] i{transform:translateX(${px(11)}px);background:var(--accent)}
footer{display:flex;justify-content:space-between;gap:${px(8)}px;padding:${px(5)}px ${px(10)}px;border-top:1px solid var(--border);color:var(--dim);font-size:${px(10.5)}px}
.hint{letter-spacing:.08em;text-transform:uppercase}
`
}

const CLIENT = `
const send = (message) => {
  const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.dominux
  const body = JSON.stringify(message)
  if (bridge) bridge.postMessage(body)
  else if (window.dominux_send) window.dominux_send(body)
}
document.addEventListener('click', (event) => {
  const row = event.target.closest('[data-action]')
  if (row === null) return
  event.preventDefault()
  send({ type: 'action', action: row.dataset.action })
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') send({ type: 'dismiss' })
})
const hover = (row) => {
  for (const entry of document.querySelectorAll('.row.hover')) entry.classList.remove('hover')
  if (row !== null) row.classList.add('hover')
}
window.__dominux_hit = (x, y, kind) => {
  const element = document.elementFromPoint(x, y)
  const row = element === null ? null : element.closest('[data-action]')
  if (kind === 'move') hover(row)
  else if (row === null) send({ type: 'dismiss' })
  else send({ type: 'action', action: row.dataset.action })
}
const report = () => send({ type: 'size', width: Math.ceil(document.body.scrollWidth), height: Math.ceil(document.body.scrollHeight) })
const noop = () => {}
requestAnimationFrame(() => requestAnimationFrame(report))
if (document.fonts !== undefined) document.fonts.ready.then(report).catch(noop)
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(report).observe(document.body)
}
`

export const menu_document = (model, theme = {}, milli = 1000) => {
  const metrics = menu_metrics(milli)
  const width = Math.round(model.width * metrics.ratio)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape_html(model.title)}</title><style>${style(theme, metrics)}.menu{--w:${width}px}</style></head><body>${render_menu(model)}<script>${CLIENT}</script></body></html>`
}
