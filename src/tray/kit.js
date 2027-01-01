import { clamp_milli } from '../display.js'
import { DEFAULT_THEME } from '../bar/theme.js'
import { FIELD_KINDS } from './provider.js'
export const FONT_STACK = "'SauceCodePro Nerd Font Mono', 'Sauce Code Pro NFM', monospace"
export const MENU_CHROME = Object.freeze({ gutter_x: 14, gutter_top: 8, gutter_bottom: 14, edge: 4, radius: 12 })
const BASE = Object.freeze({
  pad: 8,
  header: 48,
  row: 36,
  section_pad: 8,
  width: 320,
  font: 12.5,
  ...MENU_CHROME,
})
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
    width: at(BASE.width),
    font: at(BASE.font),
    gutter_x: at(BASE.gutter_x),
    gutter_top: at(BASE.gutter_top),
    gutter_bottom: at(BASE.gutter_bottom),
    edge: at(BASE.edge),
  })
}
const LOGICAL = menu_metrics(1000)
export const HEADER_HEIGHT = BASE.header
export const menu_window_width = (width, milli = 1000) => {
  const ratio = clamp_milli(milli) / 1000
  return Math.round((Number(width) + 2 * MENU_CHROME.gutter_x) * ratio)
}
const ESCAPES = Object.freeze({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })
export const escape_html = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ESCAPES[character])
const attributes = (pairs) => {
  const parts = Object.entries(pairs)
    .filter(([, value]) => value !== null && value !== undefined && value !== false)
    .map(([name, value]) => (value === true ? name : `${name}="${escape_html(value)}"`))
  return parts.length === 0 ? '' : ` ${parts.join(' ')}`
}
const detail_of = (entry) => String(entry.detail ?? entry.subtitle ?? '')
const icon_html = (glyph, image = '') =>
  image !== '' && image !== undefined && image !== null
    ? `<img class="ico img" src="${escape_html(image)}" alt="">`
    : glyph === ''
    ? ''
    : `<span class="ico">${escape_html(glyph)}</span>`
const text_html = (label, detail) =>
  `<span class="txt"><span class="lb">${escape_html(label)}</span>${
    detail === '' ? '' : `<span class="dt">${escape_html(detail)}</span>`
  }</span>`
const marker_html = (entry) =>
  entry.kind === 'radio'
    ? `<span class="mk radio" data-on="${entry.checked === true}"></span>`
    : entry.kind === 'toggle'
    ? `<span class="mk switch" data-on="${entry.checked === true}"><i></i></span>`
    : ''
const meter_ratio = (entry) => {
  const value = Number(entry.value) || 0
  const max = Number(entry.max)
  const ratio = Number.isFinite(max) && max > 0 ? value / max : value
  return Math.max(0, Math.min(1, ratio))
}
const meter_html = (entry) =>
  entry.kind !== 'meter' ? '' : `<span class="track"><i style="width:${
    Math.round(meter_ratio(entry) * 100)
  }%"></i></span>`
const slider_html = (entry) => {
  const ratio = meter_ratio(entry)
  const percent = Math.round(ratio * 100)
  const label = entry.accessible || entry.label
  return `<span class="track slider" data-slider="true" data-action="${escape_html(entry.action)}" data-value="${
    Number(ratio.toFixed(4))
  }" data-max="1" data-percent="${percent}" role="slider" tabindex="0" aria-valuemin="0" aria-valuemax="100"
    aria-valuenow="${percent}" aria-valuetext="${percent}%" aria-label="${escape_html(label)}"${
    entry.disabled ? ' aria-disabled="true" data-disabled="true"' : ''
  }><i style="width:${percent}%"></i></span>`
}
const icon_button_html = (entry) => {
  const glyph = icon_html(entry.icon, entry.image)
  if (entry.icon_action === undefined || entry.icon_action === '') return glyph
  const label = entry.icon_accessible || entry.accessible || entry.label
  const pressed = entry.checked === null || entry.checked === undefined
    ? ''
    : ` aria-pressed="${entry.checked === true}"`
  return `<button type="button" class="ico-btn" data-action="${
    escape_html(entry.icon_action)
  }" aria-label="${escape_html(label)}"${pressed}${entry.disabled ? ' disabled' : ''}>${glyph}</button>`
}
const trailing_html = (entry) => (entry.trailing === '' ? '' : `<span class="tr">${escape_html(entry.trailing)}</span>`)
const badge_html = (entry) => {
  const badge = entry.badge
  return badge === null || badge === undefined || badge === ''
    ? ''
    : `<span class="badge">${escape_html(badge)}</span>`
}
const more_html = (entry) =>
  entry.more === ''
    ? ''
    : `<button type="button" class="more" data-action="${escape_html(entry.more)}" aria-label="Actions">⋯</button>`

const control_html = (entry) => {
  if (entry.kind === 'select') {
    const options = entry.options
      .map((option) =>
        `<option value="${escape_html(option.value)}"${option.checked ? ' selected' : ''}>${
          escape_html(option.label)
        }</option>`
      )
      .join('')
    return `<select data-field="${escape_html(entry.name)}">${options}</select>`
  }
  const type = entry.kind === 'secret' ? 'password' : 'text'
  return `<input type="${type}" data-field="${escape_html(entry.name)}" value="${
    escape_html(entry.value)
  }" autocomplete="off" spellcheck="false">`
}
const field_html = (entry) =>
  `<label class="field"><span class="fl">${escape_html(entry.label)}</span>${control_html(entry)}${
    detail_of(entry) === '' ? '' : `<span class="fd">${escape_html(detail_of(entry))}</span>`
  }</label>`
const row_html = (entry) => {
  const classes = ['row', `kind-${entry.kind}`, `tone-${entry.tone}`]
  if (entry.checked === true) classes.push('is-on')
  if (entry.disabled) classes.push('is-off')
  if (entry.pending === true) classes.push('is-pending')
  const has_submenu = Array.isArray(entry.submenu) && entry.submenu.length > 0
  if (has_submenu) classes.push('has-submenu')
  const action = has_submenu && String(entry.action ?? '').startsWith('menu:')
    ? `menu-open:${String(entry.action).slice('menu:'.length)}`
    : entry.action
  const has_icon_button = entry.icon_action !== undefined && entry.icon_action !== ''
  const inner = [
    icon_button_html(entry),
    text_html(entry.label, detail_of(entry)),
    entry.kind === 'slider' ? slider_html(entry) : meter_html(entry),
    trailing_html(entry),
    badge_html(entry),
    marker_html(entry),
    more_html(entry),
    has_submenu ? '<span class="arrow" aria-hidden="true">▸</span>' : '',
  ].join('')
  const common = {
    disabled: entry.disabled,
    'aria-disabled': entry.disabled === true ? 'true' : undefined,
    'aria-checked': entry.kind === 'slider' ? undefined : entry.checked,
    'aria-label': entry.accessible,
    'data-disabled': entry.disabled === true ? 'true' : undefined,
    'data-pending': entry.pending === true ? 'true' : undefined,
    'aria-busy': entry.pending === true ? 'true' : undefined,
    'data-submenu': has_submenu ? 'true' : undefined,
  }
  if (entry.kind === 'slider') return `<div class="${classes.join(' ')}"${attributes(common)}>${inner}</div>`
  if (entry.kind === 'label' || entry.kind === 'meter' || action === '') {
    const interactive = entry.kind === 'meter' && action !== '' && !entry.disabled
    return `<div class="${classes.join(' ')}"${action === '' ? '' : ` data-action="${escape_html(action)}"`}${
      interactive ? ' role="button" tabindex="0" data-row="true"' : ''
    }${attributes(common)}>${inner}</div>`
  }
  if (entry.more !== '' || has_icon_button) {
    return `<div class="${classes.join(' ')}" role="button" tabindex="0" data-row="true" data-action="${
      escape_html(action)
    }"${attributes(common)}>${inner}</div>`
  }
  return `<button type="button" class="${classes.join(' ')}" data-row="true" data-action="${
    escape_html(action)
  }"${attributes(common)}>${inner}</button>`
}
const item_html = (entry) => {
  if (FIELD_KINDS.includes(entry.kind)) return field_html(entry)
  const row = row_html(entry)
  if (!Array.isArray(entry.submenu) || entry.submenu.length === 0) return row
  return `<div class="submenu-item">${row}<div class="submenu" role="group">${
    entry.submenu.map(section_html).join('')
  }</div></div>`
}
const section_html = (entry) => {
  const fields = entry.items.some((item) => FIELD_KINDS.includes(item.kind)) ? ' data-fields' : ''
  const title = entry.title === '' ? '' : `<h2>${escape_html(entry.title)}</h2>`
  return `<section${fields}>${title}${entry.items.map(item_html).join('')}</section>`
}
const header_html = (model) =>
  `<header>${icon_html(model.icon)}${
    text_html(model.title, model.subtitle)
  }<button type="button" class="close" data-action="__dismiss" aria-label="Close">✕</button></header>`
export const render_menu = (model) =>
  `<div class="menu" role="menu">${header_html(model)}<main>${model.sections.map(section_html).join('')}</main><div class="status" role="status" aria-live="polite" aria-atomic="true" data-status></div></div>`
export const theme_vars = (theme) =>
  Object.entries({ ...DEFAULT_THEME, ...theme })
    .map(([name, value]) => `--${name}:${escape_html(value)};`).join('')
const style = (theme, metrics) => `
:root{${theme_vars(theme)}--font:${FONT_STACK};--w:${metrics.width}px;color-scheme:dark}
*{box-sizing:border-box}
html,body{width:100%;height:100%;margin:0;padding:0;background:transparent;overflow:hidden}
body{font-family:var(--font);font-size:${metrics.font}px;line-height:1.35;color:var(--text);-webkit-font-smoothing:antialiased}
.frame{display:flex;flex-direction:column;align-items:flex-start;width:100%;height:100%;padding:${LOGICAL.gutter_top}px ${
  LOGICAL.gutter_x
}px ${LOGICAL.gutter_bottom}px}
.frame.is-bottom{justify-content:flex-end}
.menu{display:flex;flex-direction:column;width:var(--w);max-width:100%;max-height:calc(100vh - ${
  LOGICAL.gutter_top + LOGICAL.gutter_bottom
}px);background:linear-gradient(180deg,rgba(255,255,255,.045),rgba(255,255,255,0) 42%),var(--panel);border:1px solid var(--border);border-radius:${
  MENU_CHROME.radius
}px;box-shadow:0 8px 18px rgba(0,0,0,.42),0 1px 3px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.06);overflow:hidden}
.menu>header{display:flex;align-items:center;gap:10px;height:${metrics.header}px;padding:0 12px;border-bottom:1px solid var(--border);background:linear-gradient(180deg,rgba(255,255,255,.035),rgba(255,255,255,0));flex:none}
.menu>header .ico{width:22px;height:22px;border-radius:7px;background:rgba(255,255,255,.05);color:var(--accent);font-size:15px;box-shadow:inset 0 0 0 1px rgba(255,255,255,.05)}
.menu>header .ico.img{width:22px;height:22px;border-radius:6px;object-fit:contain}
.menu>header .txt{align-items:flex-start;gap:1px}
.menu>header .lb{font-size:13.5px;font-weight:700;letter-spacing:.01em;line-height:1.2}
.menu>header .dt{font-size:11px;color:var(--dim)}
.close{margin-left:auto;flex:none;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:7px;background:transparent;color:var(--dim);font-size:12px;cursor:pointer;transition:background 90ms ease,color 90ms ease}
.close:hover{background:rgba(255,255,255,.08);color:var(--text)}
.close:focus-visible{outline:none;box-shadow:inset 0 0 0 1px var(--accent)}
main{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;padding:8px;overflow-y:auto;overscroll-behavior:contain;scrollbar-color:rgba(124,124,156,.42) transparent}
main::-webkit-scrollbar{width:10px}
main::-webkit-scrollbar-track{background:transparent;margin:4px 0}
main::-webkit-scrollbar-thumb{background:rgba(124,124,156,.36);border:3px solid transparent;border-radius:999px;background-clip:content-box;min-height:32px}
main::-webkit-scrollbar-thumb:hover{background:rgba(124,124,156,.68);background-clip:content-box}
main::-webkit-scrollbar-corner{background:transparent}
section{display:flex;flex-direction:column;gap:2px;flex:none}
section+section{margin-top:8px;padding-top:8px;border-top:1px solid var(--border)}
h2{display:flex;align-items:center;gap:6px;margin:4px 8px;font-size:10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--dim)}
h2::before{content:"";flex:none;width:2px;height:9px;border-radius:1px;background:var(--accent);opacity:.8}
.row{display:flex;align-items:center;gap:10px;width:100%;min-width:0;min-height:${metrics.row}px;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:var(--text);font:inherit;text-align:left;cursor:default;transition:background 90ms ease,box-shadow 90ms ease}
button.row,.row[role="button"]{cursor:pointer}
button.row{appearance:none}
.row[data-action]:hover:not(.is-off),.row.hover:not(.is-off),.row[role="button"]:hover:not(.is-off){background:rgba(255,255,255,.055)}
.row:focus-visible{outline:none;background:rgba(255,255,255,.055);box-shadow:inset 0 0 0 1px var(--accent)}
.row:active:not(.is-off){background:rgba(255,255,255,.08)}
.row.is-off{opacity:.42}
.ico{flex:none;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;text-align:center;color:var(--dim);font-size:14px;line-height:1;border-radius:5px}
.ico.img{display:block;width:18px;height:18px;object-fit:contain;border-radius:4px}
.ico-btn{flex:none;width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;padding:0;border:0;border-radius:7px;background:transparent;color:inherit;font:inherit;cursor:pointer;transition:background 90ms ease,box-shadow 90ms ease}
.ico-btn:hover{background:rgba(255,255,255,.08)}
.ico-btn:focus-visible{outline:none;box-shadow:inset 0 0 0 1px var(--accent)}
.ico-btn:disabled{opacity:.42;cursor:default}
.tone-accent .ico{color:var(--accent)}
.tone-good .ico{color:var(--good)}
.tone-warn .ico{color:var(--warn)}
.tone-bad .ico{color:var(--bad)}
.tone-violet .ico{color:var(--violet)}
.txt{display:flex;flex-direction:column;min-width:0;flex:1;gap:1px}
.lb{font-size:13px;font-weight:500;letter-spacing:.005em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dt{color:var(--dim);font-size:11px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kind-label .lb{white-space:normal;overflow:visible;overflow-wrap:anywhere}
.kind-label .dt,.tone-bad .dt,.tone-warn .dt{white-space:normal;overflow-wrap:anywhere}
.tone-dim .lb{color:var(--dim)}
.kind-label.tone-accent .lb{color:var(--accent)}
.kind-label.tone-good .lb{color:var(--good)}
.kind-label.tone-warn .lb{color:var(--warn)}
.kind-label.tone-bad .lb{color:var(--bad)}
.kind-label.tone-violet .lb{color:var(--violet)}
.tr{flex:none;color:var(--dim);font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap;max-width:45%;overflow:hidden;text-overflow:ellipsis}
.tone-good .tr{color:var(--good)}
.tone-warn .tr{color:var(--warn)}
.tone-bad .tr{color:var(--bad)}
.badge{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 6px;border-radius:999px;background:rgba(255,255,255,.07);color:var(--dim);font-size:10px;font-weight:700;font-variant-numeric:tabular-nums}
.tone-accent .badge{background:color-mix(in srgb,var(--accent) 18%,transparent);color:var(--accent)}
.tone-good .badge{background:rgba(74,222,128,.15);color:var(--good)}
.tone-warn .badge{background:rgba(251,191,36,.15);color:var(--warn)}
.tone-bad .badge{background:rgba(251,113,133,.15);color:var(--bad)}
.more{flex:none;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:6px;background:transparent;color:var(--dim);font:inherit;cursor:pointer;transition:background 90ms ease,color 90ms ease}
.more:hover{background:rgba(255,255,255,.09);color:var(--text)}
.more:focus-visible{outline:none;box-shadow:inset 0 0 0 1px var(--accent)}
.track{flex:none;width:56px;height:6px;border-radius:999px;background:rgba(255,255,255,.09);overflow:hidden;box-shadow:inset 0 0 0 1px rgba(255,255,255,.03)}
.track i{display:block;height:100%;min-width:2px;border-radius:999px;background:var(--accent)}
.tone-good .track i{background:var(--good)}
.tone-warn .track i{background:var(--warn)}
.tone-bad .track i{background:var(--bad)}
.track.slider{position:relative;flex:0 1 112px;width:112px;min-width:72px;height:6px;cursor:pointer;touch-action:none;overflow:visible}
.track.slider:hover{background:rgba(255,255,255,.14)}
.track.slider:focus-visible{outline:none;box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 35%,transparent)}
.track.slider i{position:relative;min-width:0;overflow:visible}
.track.slider i::after{content:"";position:absolute;top:50%;right:-5px;width:10px;height:10px;margin-top:-5px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 2px var(--panel)}
.kind-slider .txt{flex:1 1 auto}
.kind-slider .tr{min-width:4ch;text-align:right}
.mk.radio,.mk.switch{flex:none;position:relative;display:inline-flex;align-items:center}
.mk.radio{width:16px;height:16px;border-radius:50%;border:1px solid var(--border);background:rgba(255,255,255,.02);transition:border-color 90ms ease,background 90ms ease}
.mk.radio[data-on="true"]{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 16%,transparent)}
.mk.radio[data-on="true"]::after{content:"";position:absolute;inset:4px;border-radius:50%;background:var(--accent)}
.mk.switch{width:30px;height:17px;border-radius:999px;border:1px solid var(--border);background:rgba(255,255,255,.04);transition:background 120ms ease,border-color 120ms ease}
.mk.switch i{position:absolute;top:2px;left:2px;width:11px;height:11px;border-radius:50%;background:var(--dim);transition:transform 120ms ease,background 120ms ease}
.mk.switch[data-on="true"]{background:color-mix(in srgb,var(--accent) 22%,transparent);border-color:var(--accent)}
.mk.switch[data-on="true"] i{transform:translateX(13px);background:var(--accent)}
.submenu-item{display:flex;flex-direction:column}
.submenu{display:flex;flex-direction:column;gap:2px;margin:2px 0 6px 12px;padding-left:10px;border-left:1px solid var(--border)}
.submenu section{padding:0}
.arrow{flex:none;color:var(--dim);font-size:11px;margin-left:2px}
section[data-fields]{gap:10px;padding:8px}
.field{display:flex;flex-direction:column;gap:4px}
.fl{font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--dim)}
.field input,.field select{width:100%;height:32px;padding:0 10px;border:1px solid var(--border);border-radius:8px;background:rgba(255,255,255,.04);color:var(--text);font:inherit;font-size:12.5px;transition:border-color 90ms ease,box-shadow 90ms ease}
.field input:hover,.field select:hover{border-color:rgba(255,255,255,.18)}
.field input:focus,.field select:focus{border-color:var(--accent);outline:none;box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 22%,transparent)}
.field input::placeholder{color:var(--dim)}
.fd{color:var(--dim);font-size:10.5px;line-height:1.3}
.row[data-pending="true"],.row.is-pending{position:relative;background:color-mix(in srgb,var(--accent) 7%,transparent);animation:dominus-pulse 1.1s ease-in-out infinite}
.row[data-pending="true"]::after,.row.is-pending::after{content:"";flex:none;width:12px;height:12px;border-radius:50%;border:2px solid color-mix(in srgb,var(--accent) 35%,transparent);border-top-color:var(--accent);animation:dominus-spin .75s linear infinite}
.row[data-pending="true"] .txt,.row.is-pending .txt{opacity:.72}
.track.slider[data-pending="true"] i{opacity:.72}
.status{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
@keyframes dominus-spin{to{transform:rotate(360deg)}}
@keyframes dominus-pulse{50%{background:color-mix(in srgb,var(--accent) 12%,transparent)}}
@media (prefers-reduced-motion:reduce){.row,.mk.switch,.mk.switch i,.close,.more,.ico-btn,.track.slider i{transition:none}.row[data-pending="true"],.row.is-pending,.row[data-pending="true"]::after,.row.is-pending::after{animation:none}.row[data-pending="true"],.row.is-pending{background:color-mix(in srgb,var(--accent) 9%,transparent)}.row[data-pending="true"]::after,.row.is-pending::after{border-color:var(--accent);opacity:.85}}
`
const CLIENT = `
let action_counter = 0
const next_action_id = () => { action_counter += 1; const menu = window.__dominux_menu === undefined ? '' : String(window.__dominux_menu); const seq = window.__dominux_seq === undefined ? 0 : window.__dominux_seq; return (menu === '' ? 'a' : menu) + ':' + seq + ':' + action_counter }
const send = (message) => { const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.dominux; const envelope = {}; if (window.__dominux_seq !== undefined) envelope.seq = window.__dominux_seq; if (window.__dominux_menu !== undefined) envelope.menu = window.__dominux_menu; if (message.type === 'action' && message.action_id === undefined) envelope.action_id = next_action_id(); const body = JSON.stringify({ ...message, ...envelope }); if (bridge) bridge.postMessage(body); else if (window.dominux_send) window.dominux_send(body) }
const fields_of = (row) => { const scope = typeof row.closest === 'function' ? row.closest('section[data-fields]') : null; const fields = {}; if (scope === null) return fields; for (const field of scope.querySelectorAll('[data-field]')) fields[field.dataset.field] = field.value; return fields }
const disabled = (node) => node !== null && node.dataset !== undefined && node.dataset.disabled === 'true'
const closest_of = (node, selector) => node !== null && node !== undefined && typeof node.closest === 'function' ? node.closest(selector) : null
const status_node = () => typeof document.querySelector === 'function' ? (document.querySelector('[data-status]') || document.querySelector('.status')) : null
const set_status = (text) => { const node = status_node(); if (node === null || node === undefined) return; if ('textContent' in node) node.textContent = text; else node.innerText = text }
const storage = () => { try { return window.sessionStorage || window.localStorage || null } catch (error) { return null } }
const storage_get = (key) => { try { const store = storage(); return store !== null && typeof store.getItem === 'function' ? store.getItem(key) : null } catch (error) { return null } }
const storage_set = (key, value) => { try { const store = storage(); if (store !== null && typeof store.setItem === 'function') store.setItem(key, value) } catch (error) {} }
const menu_key_of = () => String(window.__dominux_menu === undefined ? '' : window.__dominux_menu)
const focus_key = () => 'dominux:tray:focus:' + menu_key_of()
const scroll_key = () => 'dominux:tray:scroll:' + menu_key_of()
const pending_rows = new Map()
const pending_keys = new Set()
const row_key = (row) => row !== null && row !== undefined && row.dataset !== undefined ? String(row.dataset.action || '') : ''
const row_pending = (row) => row !== null && row !== undefined && ((row.dataset !== undefined && row.dataset.pending === 'true') || (row.classList !== undefined && typeof row.classList.contains === 'function' && row.classList.contains('is-pending')) || pending_keys.has(row_key(row)))
const remember_focus = (element) => { const node = element === undefined ? document.activeElement : element; if (node === null || node === undefined) return; const row = closest_of(node, '[data-action]'); const action = row !== null && row.dataset !== undefined ? String(row.dataset.action || '') : node.dataset !== undefined ? String(node.dataset.action || '') : ''; if (action === '') return; storage_set(focus_key(), action) }
const clear_pending = (action_id, ok) => { const entry = pending_rows.get(action_id); if (entry === undefined) { if (ok === false) set_status('Action failed'); return false } pending_rows.delete(action_id); if (entry.key !== '') pending_keys.delete(entry.key); if (entry.timer !== undefined && typeof clearTimeout === 'function') clearTimeout(entry.timer); const row = entry.row; if (row.dataset !== undefined) { if (entry.previous === undefined) delete row.dataset.pending; else row.dataset.pending = entry.previous } if (typeof row.removeAttribute === 'function') { row.removeAttribute('data-pending'); row.removeAttribute('aria-busy') } else if (typeof row.setAttribute === 'function' && entry.previous === undefined) { row.setAttribute('aria-busy', 'false') } if (row.classList !== undefined && typeof row.classList.remove === 'function') row.classList.remove('is-pending'); set_status(ok === false ? 'Action failed' : ''); return true }
const mark_pending = (row, action_id) => { if (row === null || row === undefined) return; const key = row_key(row); if (key !== '') pending_keys.add(key); const previous = row.dataset === undefined ? undefined : row.dataset.pending; if (row.dataset !== undefined) row.dataset.pending = 'true'; if (typeof row.setAttribute === 'function') { row.setAttribute('data-pending', 'true'); row.setAttribute('aria-busy', 'true') } if (row.classList !== undefined && typeof row.classList.add === 'function') row.classList.add('is-pending'); const timer = typeof setTimeout === 'function' ? setTimeout(() => { clear_pending(action_id, true) }, 15000) : undefined; pending_rows.set(action_id, { row, key, previous, timer }); set_status('Working…') }
window.__dominux_action_done = (action_id, ok) => clear_pending(String(action_id === undefined || action_id === null ? '' : action_id), ok !== false)
window.__dominux_clear_pending = () => { for (const id of [...pending_rows.keys()]) clear_pending(id, true) }
const activate = (row) => { if (row === null || row === undefined || disabled(row)) return false; if (row_pending(row)) return false; remember_focus(row); const action_id = next_action_id(); mark_pending(row, action_id); send({ type: 'action', action: row.dataset.action, fields: fields_of(row), action_id }); return true }
const target_of = (event) => event.target === null || event.target === undefined ? null : event.target.closest('[data-action]')
const slider_of = (node) => closest_of(node, '[data-slider]')
const clamp_percent = (value) => { const parsed = Number(value); return Number.isFinite(parsed) ? Math.max(0, Math.min(100, Math.round(parsed))) : 0 }
const slider_max = (slider) => { const max = Number(slider.dataset.max); return Number.isFinite(max) && max > 0 ? max : 1 }
const slider_ratio = (slider) => { const value = Number(slider.dataset.value) || 0; return Math.max(0, Math.min(1, value / slider_max(slider))) }
const slider_percent = (slider) => clamp_percent(slider_ratio(slider) * 100)
const paint_slider = (slider, percent) => { const next = clamp_percent(percent); slider.dataset.percent = String(next); slider.dataset.value = String(next / 100); if (typeof slider.setAttribute === 'function') { slider.setAttribute('aria-valuenow', String(next)); slider.setAttribute('aria-valuetext', next + '%') } const fill = typeof slider.querySelector === 'function' ? slider.querySelector('i') : null; if (fill !== null && fill.style !== undefined) fill.style.width = next + '%' }
const send_slider = (slider, percent) => { const action = String(slider.dataset.action || ''); if (action === '') return; const action_id = next_action_id(); if (slider.dataset !== undefined) slider.dataset.pending = 'true'; if (typeof slider.setAttribute === 'function') { slider.setAttribute('data-pending', 'true'); slider.setAttribute('aria-busy', 'true') } pending_rows.set(action_id, { row: slider, key: '', previous: undefined, timer: undefined }); send({ type: 'action', action: action + ':' + clamp_percent(percent), fields: fields_of(slider), action_id }) }
const commit_slider = (slider, percent) => { paint_slider(slider, percent); send_slider(slider, percent) }
const slider_at = (slider, client_x) => { const rect = typeof slider.getBoundingClientRect === 'function' ? slider.getBoundingClientRect() : null; if (rect === null || rect.width <= 0 || !Number.isFinite(Number(client_x))) return null; return clamp_percent(((Number(client_x) - rect.left) / rect.width) * 100) }
const adjust_slider = (slider, delta) => { if (slider === null || disabled(slider)) return false; commit_slider(slider, slider_percent(slider) + delta); return true }
let dragging = null
let skip_click = false
const drag_to = (client_x) => { if (dragging === null) return; const percent = slider_at(dragging, client_x); if (percent !== null) paint_slider(dragging, percent) }
const begin_drag = (slider, client_x) => { if (slider === null || disabled(slider)) return false; dragging = slider; drag_to(client_x); return true }
const stop_drag = (client_x) => { if (dragging === null) return null; drag_to(client_x); const slider = dragging; dragging = null; return slider }
const finish_drag = (client_x) => { const slider = stop_drag(client_x); if (slider !== null) send_slider(slider, slider_percent(slider)); return slider }
const drag_event = (event) => drag_to(event.clientX)
const end_pointer_drag = (event) => { if (finish_drag(event.clientX) === null) return; skip_click = true; setTimeout(() => { skip_click = false }, 0) }
document.addEventListener('click', (event) => { if (skip_click) { skip_click = false; return } const slider = slider_of(event.target); if (slider !== null) { event.preventDefault(); if (disabled(slider)) return; const percent = slider_at(slider, event.clientX); if (percent !== null) commit_slider(slider, percent); return } const row = target_of(event); if (row === null || disabled(row)) return; event.preventDefault(); activate(row) })
document.addEventListener('pointerdown', (event) => { const slider = slider_of(event.target); if (!begin_drag(slider, event.clientX)) return; event.preventDefault() })
document.addEventListener('pointermove', drag_event)
document.addEventListener('pointerup', end_pointer_drag)
document.addEventListener('pointercancel', end_pointer_drag)
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') { send({ type: 'dismiss' }); return } const slider = slider_of(event.target); if (slider !== null) { if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') { event.preventDefault(); adjust_slider(slider, -5); return } if (event.key === 'ArrowRight' || event.key === 'ArrowUp') { event.preventDefault(); adjust_slider(slider, 5); return } if (event.key === 'Home') { event.preventDefault(); commit_slider(slider, 0); return } if (event.key === 'End') { event.preventDefault(); commit_slider(slider, 100); return } } if (event.key !== 'Enter') return; const field = closest_of(event.target, '[data-field]'); const section = field === null ? null : field.closest('section[data-fields]'); const button = section === null ? null : section.querySelector('[data-action]'); if (button !== null) { event.preventDefault(); activate(button) } })
const hover = (row) => { for (const entry of document.querySelectorAll('.row.hover')) entry.classList.remove('hover'); if (row !== null) row.classList.add('hover') }
const row_of = (node) => node === null ? null : typeof node.closest === 'function' ? node.closest('.row') ?? node : node
const ratio = () => window.devicePixelRatio || 1
const hover_at = (element) => { const row = closest_of(element, '[data-action]'); hover(row === null ? null : row_of(row)) }
const press_at = (element, client_x) => { const slider = slider_of(element); if (slider !== null) { begin_drag(slider, client_x); return } const row = closest_of(element, '[data-action]'); if (row !== null) activate(row) }
window.__dominux_hit = (x, y, kind) => { const scale = ratio(); const client_x = x / scale; const element = document.elementFromPoint(client_x, y / scale); if (kind === 'move') { hover_at(element); return } if (kind === 'drag') { drag_to(client_x); return } if (kind === 'release') { finish_drag(client_x); return } if (kind === 'press') press_at(element, client_x) }
const main_node = () => typeof document.querySelector === 'function' ? document.querySelector('main') : null
const scroll_state = () => { const main = main_node(); if (main === null || main === undefined) return null; return { top: Math.round(Number(main.scrollTop) || 0), max: Math.round((Number(main.scrollHeight) || 0) - (Number(main.clientHeight) || 0)) } }
let last_scroll = ''
const send_scroll = (state) => { if (state === null) return; const key = state.top + 'x' + state.max; if (key === last_scroll) return; last_scroll = key; storage_set(scroll_key(), String(state.top)); send({ type: 'scroll', top: state.top, max: state.max }) }
const report_scroll = () => { send_scroll(scroll_state()) }
window.__dominux_scroll = (delta) => { const main = main_node(); if (main !== null && main !== undefined) main.scrollTop += delta / ratio(); send_scroll(scroll_state()) }
const restore_scroll = () => { const main = main_node(); if (main === null || main === undefined) return; let top = Number(window.__dominux_scroll_top); if (!Number.isFinite(top) || top < 0) top = Number(storage_get(scroll_key())); if (Number.isFinite(top) && top > 0) main.scrollTop = top }
const restore_focus = () => { const action = storage_get(focus_key()); if (action === null || action === '') return; const nodes = typeof document.querySelectorAll === 'function' ? document.querySelectorAll('[data-action]') : []; for (const node of nodes || []) { if (node.dataset !== undefined && String(node.dataset.action || '') === action) { if (typeof node.focus === 'function') node.focus({ preventScroll: true }); return } } }
const rows = () => [...document.querySelectorAll('[data-row]')].filter((row) => !disabled(row))
const move_hover = (step) => { const list = rows(); if (list.length === 0) return; const current = document.querySelector('.row.hover'); const at = list.indexOf(current); const next = at < 0 ? (step > 0 ? 0 : list.length - 1) : (at + step + list.length) % list.length; hover(list[next]); if (typeof list[next].focus === 'function') list[next].focus({ preventScroll: true }); if (typeof list[next].scrollIntoView === 'function') list[next].scrollIntoView({ block: 'nearest' }); remember_focus(list[next]) }
const hovered_slider = () => { const row = document.querySelector('.row.hover') || document.activeElement; if (row === null || row === undefined) return null; const direct = slider_of(row); if (direct !== null) return direct; return typeof row.querySelector === 'function' ? row.querySelector('[data-slider]') : null }
const hovered_action = () => { const row = document.querySelector('.row.hover') || document.activeElement; if (row === null || typeof row.closest !== 'function') return null; if (slider_of(row) !== null) return null; if (typeof row.querySelector === 'function' && row.querySelector('[data-slider]') !== null) return null; return row.closest('[data-action]') }
window.__dominux_key = (message) => {
  const keyval = Number(message && message.keyval) || 0; const state = Number(message && message.state) || 0
  if (keyval === 0xff1b) { send({ type: 'dismiss' }); return true }
  if (keyval === 0xff0d || keyval === 0xff8d) { if (hovered_slider() !== null) return false; const button = hovered_action(); if (button !== null) { activate(button); return true } return false }
  if (keyval === 0xff52) { move_hover(-1); return true }
  if (keyval === 0xff54) { move_hover(1); return true }
  if (keyval === 0xff09) { move_hover((state & 1) !== 0 ? -1 : 1); return true }
  const slider = hovered_slider()
  if (keyval === 0xff50 && slider !== null) { commit_slider(slider, 0); return true }
  if (keyval === 0xff57 && slider !== null) { commit_slider(slider, 100); return true }
  if ((keyval === 0xff51 || keyval === 0xff53) && slider !== null) { adjust_slider(slider, keyval === 0xff51 ? -5 : 5); return true }
  if (keyval === 0xff53) { const row = document.querySelector('.row.hover'); if (row !== null && row.dataset && row.dataset.submenu) { activate(row); return true } return false }
  if (keyval === 0xff51) { const row = document.querySelector('.row.hover'); const action = row === null || !row.dataset ? '' : String(row.dataset.action || ''); if (action.startsWith('menu-open:')) { send({ type: 'action', action: 'menu-close:' + action.slice('menu-open:'.length), fields: {} }); return true } return false }
  const text = String((message && message.text) || ''); const input = document.activeElement
  if (text !== '' && input !== null && typeof input.value === 'string') { input.value += text; input.dispatchEvent(new Event('input', { bubbles: true })); return true }
  return false
}
let report_pending = false
let last_size = ''
const measure = () => {
  const scale = ratio(); const menu = document.querySelector('.menu'); const main = document.querySelector('main')
  const header = document.querySelector('header')
  const frame = document.querySelector('.frame')
  const padding = frame !== null && typeof getComputedStyle === 'function' ? (parseFloat(getComputedStyle(frame).paddingTop) || 0) + (parseFloat(getComputedStyle(frame).paddingBottom) || 0) : 0
  const border = menu === null ? 0 : menu.offsetHeight - menu.clientHeight
  const height = main === null ? document.body.scrollHeight : (header === null ? 0 : header.offsetHeight) + main.scrollHeight + border + padding
  return { width: Math.ceil(document.body.scrollWidth * scale), height: Math.ceil(height * scale) }
}
const send_size = () => {
  report_pending = false
  const size = measure()
  const key = size.width + 'x' + size.height
  if (key === last_size) return
  last_size = key
  send({ type: 'size', seq: window.__dominux_seq || 0, width: size.width, height: size.height })
}
const report = () => {
  if (report_pending) return
  report_pending = true
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(send_size)
  else if (typeof setTimeout === 'function') setTimeout(send_size, 0)
  else send_size()
}
const init_main = main_node()
if (init_main !== null && init_main !== undefined && typeof init_main.addEventListener === 'function') { init_main.addEventListener('scroll', report_scroll) }
if (typeof document.addEventListener === 'function') { document.addEventListener('focusin', (event) => { remember_focus(event && event.target) }) }
const noop = () => {}
restore_scroll(); restore_focus()
requestAnimationFrame(() => { restore_scroll(); restore_focus(); report() })
if (document.fonts !== undefined) document.fonts.ready.then(report).catch(noop)
if (typeof ResizeObserver !== 'undefined') { new ResizeObserver(report).observe(document.body) }
`
export const menu_document = (model, theme = {}, seq = 0, width = model.width, options = {}) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape_html(model.title)}</title><style>${
    style(theme, LOGICAL)
  }.menu{--w:${width}px}</style></head><body><div class="frame${options?.bottom === true ? ' is-bottom' : ''}">${
    render_menu(model)
  }</div><script>window.__dominux_seq=${
    Number(seq) || 0
  };window.__dominux_menu=${
    JSON.stringify(String(options?.id ?? options?.menu_id ?? options?.menu ?? model.id ?? ''))
  }${
    options?.scroll_top === undefined ? '' : `;window.__dominux_scroll_top=${Math.max(0, Math.round(Number(options.scroll_top) || 0))}`
  }</script><script>${CLIENT}</script></body></html>`
