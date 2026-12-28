// kit — the minimal UI kit shared by every tray menu. It renders a menu model
// (`provider.js`) to one self-contained HTML document; the popup host only has
// to load the string and forward page messages back to the runtime.

import { clamp_milli } from '../display.js'
import { DEFAULT_THEME } from '../bar/theme.js'

export const FONT_STACK = "'SauceCodePro Nerd Font Mono', 'Sauce Code Pro NFM', monospace"

const BASE = Object.freeze({ pad: 8, header: 44, row: 34, section_pad: 8, footer: 26, width: 320, font: 12.5 })

// CSS stays in logical pixels: WebKit already renders at the session scale, so
// the document must not multiply the sizes a second time. The popup window and
// every height the host computes are physical pixels instead.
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

const LOGICAL = menu_metrics(1000)

export const MENU_PAD = BASE.pad
export const HEADER_HEIGHT = BASE.header

const ESCAPES = Object.freeze({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })

export const escape_html = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ESCAPES[character])

const attributes = (pairs) => {
  const parts = Object.entries(pairs)
    .filter(([, value]) => value !== null && value !== undefined && value !== false)
    .map(([name, value]) => (value === true ? name : `${name}="${escape_html(value)}"`))
  return parts.length === 0 ? '' : ` ${parts.join(' ')}`
}

const icon_html = (glyph, image = '') => {
  if (image !== '' && image !== undefined && image !== null) {
    return `<img class="ico img" src="${escape_html(image)}" alt="">`
  }
  return glyph === '' ? '' : `<span class="ico">${escape_html(glyph)}</span>`
}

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

const more_html = (entry) =>
  entry.more === ''
    ? ''
    : `<button type="button" class="more" data-action="${escape_html(entry.more)}" aria-label="Actions">⋯</button>`

const FIELD_KINDS = Object.freeze(['input', 'secret', 'select'])

const control_html = (entry) => {
  if (entry.kind === 'select') {
    const options = entry.options
      .map((option) => `<option value="${escape_html(option.value)}"${option.checked ? ' selected' : ''}>${escape_html(option.label)}</option>`)
      .join('')
    return `<select data-field="${escape_html(entry.name)}">${options}</select>`
  }
  const type = entry.kind === 'secret' ? 'password' : 'text'
  return `<input type="${type}" data-field="${escape_html(entry.name)}" value="${escape_html(entry.value)}" autocomplete="off" spellcheck="false">`
}

const field_html = (entry) =>
  `<label class="field"><span class="fl">${escape_html(entry.label)}</span>${control_html(entry)}${entry.detail === '' ? '' : `<span class="fd">${escape_html(entry.detail)}</span>`}</label>`

const row_html = (entry) => {
  const classes = ['row', `kind-${entry.kind}`, `tone-${entry.tone}`]
  if (entry.checked === true) classes.push('is-on')
  if (entry.disabled) classes.push('is-off')
  const has_submenu = Array.isArray(entry.submenu) && entry.submenu.length > 0
  if (has_submenu) classes.push('has-submenu')
  const action = has_submenu && String(entry.action ?? '').startsWith('menu:')
    ? `menu-open:${String(entry.action).slice('menu:'.length)}`
    : entry.action
  const inner = [
    icon_html(entry.icon, entry.image),
    text_html(entry.label, entry.detail),
    meter_html(entry),
    trailing_html(entry),
    marker_html(entry),
    more_html(entry),
    has_submenu ? '<span class="arrow" aria-hidden="true">▸</span>' : '',
  ].join('')
  const common = {
    disabled: entry.disabled,
    'aria-checked': entry.checked,
    'aria-label': entry.accessible,
    'data-submenu': has_submenu ? 'true' : undefined,
  }
  if (entry.kind === 'label' || entry.kind === 'meter' || action === '') {
    return `<div class="${classes.join(' ')}"${action === '' ? '' : ` data-action="${escape_html(action)}"`}${attributes(common)}>${inner}</div>`
  }
  if (entry.more !== '') {
    return `<div class="${classes.join(' ')}" role="button" tabindex="0" data-action="${escape_html(action)}"${attributes(common)}>${inner}</div>`
  }
  return `<button type="button" class="${classes.join(' ')}" data-action="${escape_html(action)}"${attributes(common)}>${inner}</button>`
}

const item_html = (entry) => {
  if (FIELD_KINDS.includes(entry.kind)) return field_html(entry)
  const row = row_html(entry)
  if (!Array.isArray(entry.submenu) || entry.submenu.length === 0) return row
  const nested = entry.submenu.map(section_html).join('')
  return `<div class="submenu-item">${row}<div class="submenu" role="group">${nested}</div></div>`
}

const section_html = (entry) => {
  const fields = entry.items.some((item) => FIELD_KINDS.includes(item.kind)) ? ' data-fields' : ''
  const title = entry.title === '' ? '' : `<h2>${escape_html(entry.title)}</h2>`
  return `<section${fields}>${title}${entry.items.map(item_html).join('')}</section>`
}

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

const style = (theme, metrics) => `
:root{${theme_vars(theme)}--font:${FONT_STACK};--w:${metrics.width}px;color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:transparent;overflow:hidden}
body{font-family:var(--font);font-size:${metrics.font}px;line-height:1.35;color:var(--text);-webkit-font-smoothing:antialiased}
.menu{display:flex;flex-direction:column;width:var(--w);max-height:100vh;background:var(--panel);border:1px solid var(--border);border-radius:8px;box-shadow:0 14px 34px rgba(0,0,0,.55);overflow:hidden}
header{display:flex;align-items:center;gap:8px;height:${metrics.header}px;padding:0 10px;border-bottom:1px solid var(--border);background:linear-gradient(180deg,rgba(255,255,255,.03),transparent);flex:none}
header .txt{align-items:flex-start}
header .lb{font-weight:700;letter-spacing:.02em}
header .dt{font-size:11px}
.close{margin-left:auto;width:20px;height:20px;border:0;border-radius:5px;background:transparent;color:var(--dim);font-size:11px;cursor:pointer}
.close:hover{background:rgba(255,255,255,.07);color:var(--text)}
main{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;padding:6px 6px 4px;overflow-y:auto;overscroll-behavior:contain}
main::-webkit-scrollbar{width:10px}
main::-webkit-scrollbar-track{background:transparent;margin:4px 0}
main::-webkit-scrollbar-thumb{background:rgba(124,124,156,.42);border:3px solid transparent;border-radius:6px;background-clip:content-box;min-height:28px}
main::-webkit-scrollbar-thumb:hover{background:rgba(124,124,156,.75);background-clip:content-box}
main::-webkit-scrollbar-corner{background:transparent}
section{display:flex;flex-direction:column;gap:2px;padding:2px 0;flex:none}
section+section{border-top:1px solid var(--border);margin-top:4px;padding-top:6px}
h2{margin:2px 8px 4px;font-size:10px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--dim)}
.row{display:flex;align-items:center;gap:9px;width:100%;min-height:${metrics.row}px;padding:5px 8px;border:0;border-radius:7px;background:transparent;color:var(--text);font:inherit;text-align:left;cursor:default}
button.row{cursor:pointer}
button.row:hover:not(.is-off),button.row.hover:not(.is-off),button.row:focus-visible{background:rgba(255,255,255,.06);outline:none}
button.row:focus-visible{box-shadow:inset 0 0 0 1px var(--accent)}
.row.is-off{opacity:.45}
.ico{width:16px;text-align:center;color:var(--dim);font-size:14px;line-height:1;flex:none}
.ico.img{object-fit:contain;height:16px;display:inline-block}
.tone-accent .ico{color:var(--accent)}.tone-good .ico{color:var(--good)}.tone-warn .ico{color:var(--warn)}
.tone-bad .ico{color:var(--bad)}.tone-violet .ico{color:var(--violet)}
.submenu-item{display:flex;flex-direction:column}
.submenu{display:flex;flex-direction:column;gap:2px;margin:0 0 4px 10px;padding-left:10px;border-left:1px solid var(--border)}
.submenu section{padding:0}
.arrow{flex:none;color:var(--dim);font-size:11px;margin-left:2px}
.txt{display:flex;flex-direction:column;min-width:0;flex:1}
.lb{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dt{color:var(--dim);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tr{color:var(--dim);font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap}
.more{flex:none;width:22px;height:20px;border:0;border-radius:5px;background:transparent;color:var(--dim);font:inherit;cursor:pointer}
.more:hover{background:rgba(255,255,255,.09);color:var(--text)}
.tone-good .tr{color:var(--good)}.tone-warn .tr{color:var(--warn)}.tone-bad .tr{color:var(--bad)}
.track{width:52px;height:4px;border-radius:2px;background:rgba(255,255,255,.09);overflow:hidden;flex:none}
.track i{display:block;height:100%;background:var(--accent);border-radius:2px}
.tone-good .track i{background:var(--good)}.tone-warn .track i{background:var(--warn)}.tone-bad .track i{background:var(--bad)}
.mk.radio,.mk.switch{width:15px;height:15px;border-radius:50%;border:1.5px solid var(--border);flex:none;position:relative}
.mk.radio[data-on="true"]{border-color:var(--accent)}
.mk.radio[data-on="true"]::after{content:"";position:absolute;inset:3px;border-radius:50%;background:var(--accent)}
.mk.switch{width:26px;height:15px;border-radius:8px;transition:background 120ms}
.mk.switch i{position:absolute;top:2px;left:2px;width:9px;height:9px;border-radius:50%;background:var(--dim);transition:transform 120ms,background 120ms}
.mk.switch[data-on="true"]{background:rgba(34,211,238,.22);border-color:var(--accent)}
.mk.switch[data-on="true"] i{transform:translateX(11px);background:var(--accent)}
section[data-fields]{gap:6px;padding:6px 8px}
.field{display:flex;flex-direction:column;gap:3px}
.fl{font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--dim)}
.field input,.field select{width:100%;height:30px;padding:0 8px;border:1px solid var(--border);border-radius:6px;background:rgba(255,255,255,.05);color:var(--text);font:inherit}
.field input:focus,.field select:focus{border-color:var(--accent);outline:none}
.fd{color:var(--dim);font-size:10.5px}
footer{display:flex;justify-content:space-between;gap:8px;padding:5px 10px;border-top:1px solid var(--border);color:var(--dim);font-size:10.5px;flex:none}
.hint{letter-spacing:.08em;text-transform:uppercase}
`

const CLIENT = `
const send = (message) => {
  const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.dominux
  const seq = window.__dominux_seq
  const body = JSON.stringify(seq === undefined ? message : { ...message, seq })
  if (bridge) bridge.postMessage(body)
  else if (window.dominux_send) window.dominux_send(body)
}
const fields_of = (row) => {
  const scope = typeof row.closest === 'function' ? row.closest('section[data-fields]') : null
  const fields = {}
  if (scope === null) return fields
  for (const field of scope.querySelectorAll('[data-field]')) fields[field.dataset.field] = field.value
  return fields
}
const activate = (row) => send({ type: 'action', action: row.dataset.action, fields: fields_of(row) })
document.addEventListener('click', (event) => {
  const row = event.target.closest('[data-action]')
  if (row === null) return
  event.preventDefault()
  activate(row)
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { send({ type: 'dismiss' }); return }
  if (event.key !== 'Enter') return
  const field = event.target.closest('[data-field]')
  const section = field === null ? null : field.closest('section[data-fields]')
  const button = section === null ? null : section.querySelector('[data-action]')
  if (button !== null) { event.preventDefault(); activate(button) }
})
const hover = (row) => {
  for (const entry of document.querySelectorAll('.row.hover')) entry.classList.remove('hover')
  if (row !== null) row.classList.add('hover')
}
const ratio = () => window.devicePixelRatio || 1
window.__dominux_hit = (x, y, kind) => {
  const scale = ratio()
  const element = document.elementFromPoint(x / scale, y / scale)
  const row = element === null ? null : element.closest('[data-action]')
  if (kind === 'move') hover(row)
  else if (row === null) send({ type: 'dismiss' })
  else activate(row)
}
window.__dominux_scroll = (delta) => {
  const main = document.querySelector('main')
  if (main !== null) main.scrollTop += delta / ratio()
  send({ type: 'scroll', top: main === null ? -1 : Math.round(main.scrollTop), max: main === null ? -1 : Math.round(main.scrollHeight - main.clientHeight) })
}
const rows = () => [...document.querySelectorAll('[data-action]')].filter((row) => !row.disabled)
const move_hover = (step) => {
  const list = rows()
  if (list.length === 0) return
  const current = document.querySelector('.row.hover')
  const at = list.indexOf(current)
  const next = at < 0 ? (step > 0 ? 0 : list.length - 1) : (at + step + list.length) % list.length
  hover(list[next])
  if (typeof list[next].focus === 'function') list[next].focus({ preventScroll: true })
  if (typeof list[next].scrollIntoView === 'function') list[next].scrollIntoView({ block: 'nearest' })
}
const hovered_action = () => {
  const row = document.querySelector('.row.hover') || document.activeElement
  return row === null || typeof row.closest !== 'function' ? null : row.closest('[data-action]')
}
window.__dominux_key = (message) => {
  const keyval = Number(message && message.keyval) || 0
  const state = Number(message && message.state) || 0
  if (keyval === 0xff1b) { send({ type: 'dismiss' }); return true }
  if (keyval === 0xff0d || keyval === 0xff8d) {
    const button = hovered_action()
    if (button !== null) { activate(button); return true }
    return false
  }
  if (keyval === 0xff52) { move_hover(-1); return true }
  if (keyval === 0xff54) { move_hover(1); return true }
  if (keyval === 0xff09) { move_hover((state & 1) !== 0 ? -1 : 1); return true }
  if (keyval === 0xff53) {
    const row = document.querySelector('.row.hover')
    if (row !== null && row.dataset && row.dataset.submenu) { activate(row); return true }
    return false
  }
  if (keyval === 0xff51) {
    const row = document.querySelector('.row.hover')
    const action = row === null || !row.dataset ? '' : String(row.dataset.action || '')
    if (action.startsWith('menu-open:')) {
      send({ type: 'action', action: 'menu-close:' + action.slice('menu-open:'.length), fields: {} })
      return true
    }
    return false
  }
  const text = String((message && message.text) || '')
  const input = document.activeElement
  if (text !== '' && input !== null && typeof input.value === 'string') {
    input.value += text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }
  return false
}
const report = () => {
  const scale = ratio()
  const menu = document.querySelector('.menu')
  const main = document.querySelector('main')
  const header = document.querySelector('header')
  const footer = document.querySelector('footer')
  const border = menu === null ? 0 : menu.offsetHeight - menu.clientHeight
  const height = main === null
    ? document.body.scrollHeight
    : (header === null ? 0 : header.offsetHeight) + main.scrollHeight + (footer === null ? 0 : footer.offsetHeight) + border
  send({ type: 'size', seq: window.__dominux_seq || 0, width: Math.ceil(document.body.scrollWidth * scale), height: Math.ceil(height * scale) })
}
const noop = () => {}
requestAnimationFrame(() => requestAnimationFrame(report))
if (document.fonts !== undefined) document.fonts.ready.then(report).catch(noop)
// A resident view can measure before the last row has been laid out.
setTimeout(report, 60)
setTimeout(report, 220)
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(report).observe(document.body)
}
`

export const menu_document = (model, theme = {}, seq = 0, width = model.width) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape_html(model.title)}</title><style>${style(theme, LOGICAL)}.menu{--w:${width}px}</style></head><body>${render_menu(model)}<script>window.__dominux_seq=${Number(seq) || 0}</script><script>${CLIENT}</script></body></html>`
