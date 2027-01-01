import { DEFAULT_THEME, rgb } from '../bar/theme.js'
import { escape_html, FONT_STACK } from '../tray/kit.js'
import {
  ARROW,
  DIALOG_HINT,
  FORM_HINT,
  glyph_of,
  HINTS,
  KIND_LABELS,
  monogram,
  PANEL_ALPHA,
  PLACEHOLDERS,
  ROLES,
  STAGES,
} from './style.js'
export { monogram }
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => escapes[character])
const blank_pane = (role) => ({
  role,
  open: true,
  active: false,
  pending: true,
  query: '',
  chosen: '',
  cursor: 0,
  rows: [],
  form: null,
})
const panes_of = (value) => STAGES.map((role, at) => value.panes?.[at] ?? blank_pane(role))
const count_of = (pane, stage) => {
  const count = Number(pane?.total ?? pane?.rows?.length ?? 0)
  return `${count} ${KIND_LABELS[stage] ?? 'results'}`
}
export const client_render = (view) => {
  const row = (entry, index, cursor) =>
    `<li class="row${index === cursor ? ' is-on' : ''}" data-index="${index}">` +
    `<span class="mono k-${esc(entry.kind)}">${esc(glyph_of(entry))}</span>` +
    `<span class="txt"><span class="lb">${esc(entry.label)}</span>${
      entry.detail === '' ? '' : `<span class="dt">${esc(entry.detail)}</span>`
    }</span>` +
    `${entry.kind === '' ? '' : `<span class="chip">${esc(entry.kind)}</span>`}${
      entry.hint ? `<span class="hint">${esc(entry.hint)}</span>` : ''
    }</li>`
  const form_row = (field, index, active) =>
    `<li class="row form${index === active ? ' is-on' : ''}" data-index="${index}">` +
    `<span class="lb">${esc(field.label)}</span><span class="q">${
      esc(field.secret ? '*'.repeat(String(field.value).length) : field.value)
    }</span>` +
    `${index === active ? '<span class="caret"></span>' : ''}</li>`
  const empty_html = (entry) => {
    const query = String(entry.query ?? ''), title = query === '' ? 'Nothing here yet' : 'No matches',
      detail = query === '' ? 'Start typing to search' : `Nothing matched "${query}"`
    return `<div class="empty"><span class="t">${esc(title)}</span><span class="d">${esc(detail)}</span></div>`
  }
  const pane = (entry, index) => {
    const role = ROLES[entry.role] ?? entry.role, text = entry.active ? entry.query : entry.chosen
    const classes = ['pane', entry.active ? 'is-active' : entry.pending ? 'is-pending' : 'is-done'].join(' ') +
      (entry.open === false ? ' is-closed' : '')
    const ghost = text === '', arrow = index < STAGES.length - 1 ? `<span class="arrow">${ARROW}</span>` : ''
    const placeholder = PLACEHOLDERS[entry.role] ?? ''
    const field = `<div class="field"><span class="role">${esc(role)}</span><span class="q${
      ghost ? ' is-ghost' : ''
    }">${esc(ghost ? placeholder : text)}</span><span class="caret"></span>${arrow}</div>`
    const rows = entry.form
      ? `<ol class="rows form">${
        entry.form.fields.map((item, at) => form_row(item, at, entry.form.index)).join('')
      }</ol>`
      : entry.active !== true
      ? ''
      : (entry.rows ?? []).length === 0
      ? empty_html(entry)
      : `<ol class="rows">${
        (entry.rows ?? []).map((item, at) => row(item, (Number(entry.offset) || 0) + at, entry.cursor)).join('')
      }</ol>`
    return `<section class="${classes}" data-role="${esc(entry.role)}">${field}${rows}</section>`
  }
  const dialog_row = (entry, index, active) => {
    const value = entry.kind === 'toggle'
      ? (entry.value === true ? '[x]' : '[ ]')
      : entry.kind === 'action'
      ? ''
      : String(entry.value ?? '')
    return `<li class="row dlg${index === active ? ' is-on' : ''}" data-index="${index}">` +
      `<span class="txt"><span class="lb">${esc(entry.label)}</span>${
        entry.detail === '' ? '' : `<span class="dt">${esc(entry.detail)}</span>`
      }</span>${value === '' ? '' : `<span class="val">${esc(value)}</span>`}</li>`
  }
  const dialog_html = (dialog) => {
    const rows = (dialog.rows ?? []).map((entry, at) => dialog_row(entry, at, dialog.index)).join('')
    return `<main class="dialog"><ol class="rows dialog-rows">${rows}</ol></main>`
  }
  const stage = Math.max(0, Math.min(Number(view.stage) || 0, STAGES.length - 1)), panes = panes_of(view)
  const visible = panes.filter((entry) => entry.open !== false)
  const dialog = view.dialog === null || view.dialog === undefined ? null : view.dialog
  const hint = dialog !== null ? DIALOG_HINT : panes[1]?.form != null ? FORM_HINT : HINTS[stage]
  const active = panes.find((entry) => entry.active === true) ?? null
  const title = dialog !== null ? dialog.title : view.title,
    subtitle = dialog !== null
      ? `${Number(dialog.index) + 1}/${Number(dialog.total) || (dialog.rows ?? []).length}`
      : view.subtitle
  const columns = `repeat(${Math.max(1, visible.length)},minmax(0,1fr))`
  return `<div class="launcher" data-stage="${stage}">` +
    `<header><span class="title">${esc(title)}</span><span class="sub">${esc(subtitle)}</span></header>` +
    `${dialog !== null ? dialog_html(dialog) : `<main class="sentence" style="grid-template-columns:${columns}">${
      visible.map(pane).join('')
    }</main>`}` +
    `<footer><span>${esc(hint)}</span>${
      active === null || dialog !== null ? '' : `<span class="count">${esc(count_of(active, stage))}</span>`
    }</footer></div>`
}
const panel_alpha_of = (panel) => {
  const [red, green, blue] = rgb(panel), alpha = (PANEL_ALPHA / 255).toFixed(2)
  return `rgba(${red},${green},${blue},${alpha})`
}
const theme_vars = (theme) => {
  const merged = { ...DEFAULT_THEME, ...theme }
  return Object.entries({ ...merged, 'panel-alpha': panel_alpha_of(merged.panel) })
    .map(([name, value]) => `--${name}:${String(value)};`)
    .join('')
}
const STYLE = (theme) => `
:root{${theme_vars(theme)}--font:${FONT_STACK}}
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:transparent;color:var(--text);font-family:var(--font);font-size:14px;line-height:1.35;-webkit-font-smoothing:antialiased}
::selection{background:rgba(34,211,238,.28);color:var(--text)}
#app{height:100%}
.launcher{display:flex;flex-direction:column;height:100%;border:1px solid var(--border);border-radius:14px;background:linear-gradient(180deg,rgba(255,255,255,.045),rgba(255,255,255,0) 42%),var(--panel-alpha);box-shadow:0 24px 60px -18px rgba(0,0,0,.7),inset 0 1px 0 rgba(255,255,255,.05);overflow:hidden}
header{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 18px;border-bottom:1px solid var(--border);font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;flex:none}
header .title{display:flex;align-items:center;gap:8px;color:var(--accent);opacity:.95}
header .title::before{content:"";width:3px;height:11px;border-radius:2px;background:var(--accent)}
header .sub{color:var(--dim)}
main{flex:1;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-template-rows:auto minmax(0,1fr);min-height:0;overflow:hidden}
.pane{display:contents}.pane:nth-of-type(1)>.field{grid-column:1}.pane:nth-of-type(2)>.field{grid-column:2}.pane:nth-of-type(3)>.field{grid-column:3}
.pane.is-pending .field{opacity:.7}
.field{grid-row:1;display:flex;align-items:center;gap:10px;min-width:0;padding:13px 18px;border-right:1px solid var(--border);border-bottom:1px solid var(--border)}
.pane:nth-of-type(3)>.field,.pane:nth-last-of-type(1)>.field{border-right:0}
.field .role{flex:none;padding:2px 7px;border-radius:6px;background:transparent;box-shadow:inset 0 0 0 1px var(--border);color:var(--dim);font-size:9.5px;letter-spacing:.12em;text-transform:uppercase}
.pane.is-active .field .role{box-shadow:inset 0 0 0 1px var(--accent);background:rgba(34,211,238,.14);color:var(--accent)}.pane.is-done .field .q{color:var(--text);opacity:.78}
.field .q{flex:1;white-space:pre;overflow:hidden;text-overflow:ellipsis;font-size:14px}.pane:not(.is-active) .field .q{color:var(--dim)}
.field .q.is-ghost{color:var(--dim);opacity:.55;font-style:italic}
.field .caret{width:2px;height:18px;flex:none;border-radius:1px;background:var(--accent);opacity:.9;animation:blink 1.06s steps(1) infinite}
.pane:not(.is-active) .field .caret{visibility:hidden}.field .arrow{flex:none;color:var(--dim);opacity:.7;font-size:11px}
@keyframes blink{50%{opacity:0}}@media (prefers-reduced-motion:reduce){.field .caret{animation:none}}
.rows{grid-row:2;grid-column:1/-1;margin:0;padding:8px 8px 10px;list-style:none;overflow-y:auto;overflow-x:hidden;min-height:0;overscroll-behavior:contain}
.rows::-webkit-scrollbar{width:8px}.rows::-webkit-scrollbar-thumb{background:rgba(124,124,156,.42);border:2px solid transparent;border-radius:5px;background-clip:content-box}.rows::-webkit-scrollbar-track{background:transparent}
.row{display:flex;align-items:center;gap:12px;min-height:46px;padding:6px 10px;border-radius:8px;cursor:default;border:1px solid transparent}
.row:not(.is-on):hover{background:rgba(255,255,255,.04)}
.row.is-on{background:rgba(255,255,255,.08)!important;box-shadow:inset 2px 0 0 var(--accent),inset 0 0 0 1px rgba(255,255,255,.08);border-radius:8px}
.row.form .q{flex:1;white-space:pre;overflow:hidden;text-overflow:ellipsis;font-size:14px}.row.form .caret{width:2px;height:18px;flex:none;border-radius:1px;background:var(--accent)}
.row.form{display:grid;grid-template-columns:150px minmax(0,1fr) auto;gap:10px}
.mono{width:28px;height:28px;flex:none;display:grid;place-items:center;border-radius:6px;background:rgba(255,255,255,.06);box-shadow:inset 0 0 0 1px rgba(255,255,255,.08);color:var(--accent);font-size:13px;font-weight:600}
.mono.k-host{color:var(--violet)}.mono.k-command{color:var(--good)}.mono.k-folder{color:var(--warn)}.mono.k-collection{color:var(--neon)}.mono.k-media{color:var(--violet)}
.txt{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.lb{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dt{color:var(--dim);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chip{flex:none;padding:1px 6px;border-radius:5px;background:rgba(255,255,255,.05);color:var(--dim);font-size:9.5px;letter-spacing:.1em;text-transform:uppercase}
.hint{flex:none;color:var(--accent);font-size:10px;letter-spacing:.08em;text-transform:uppercase;opacity:.85}
.empty{grid-row:2;grid-column:1/-1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:18px;text-align:center;color:var(--dim)}
.empty .t{color:var(--text);font-size:14px}.empty .d{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
footer{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:9px 18px;border-top:1px solid var(--border);color:var(--dim);font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}
footer .count{color:var(--dim);flex:none}
.dialog{flex:1;min-height:0;display:flex;overflow:hidden}
.dialog-rows{grid-row:auto;grid-column:auto;flex:1;width:100%}
.row.dlg{gap:12px}.row.dlg .lb{font-size:14px}.val{flex:none;color:var(--accent);font-size:12px;letter-spacing:.04em}
`
const json_text = (value) => JSON.stringify(value ?? null).replace(/</g, '\\u003c')
const CLIENT = (view) => `
const render = ${String(client_render)};
const send = (message) => {
  const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.dominux
  const body = JSON.stringify(message)
  if (bridge) bridge.postMessage(body)
  else if (window.dominux_send) window.dominux_send(body)
}
const apply = (view) => { const host = document.getElementById('app'); if (host !== null) host.innerHTML = render(view) }
window.dominux_apply = (value) => apply(typeof value === 'string' ? JSON.parse(value) : value)
document.addEventListener('click', (event) => {
  const row = event.target.closest('.row'), pane = event.target.closest('.pane')
  if (row === null || pane === null || !pane.classList.contains('is-active')) return
  send({ type: 'select', index: Number(row.dataset.index) })
})
document.addEventListener('dblclick', (event) => { if (event.target.closest('.row') !== null) send({ type: 'run' }) })
apply(${json_text(view)});
`
export const launcher_document = (view, theme = {}) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape_html(view?.title ?? 'dominux')}</title>` +
  `<style>${STYLE(theme)}</style></head><body><div id="app"></div><script>${CLIENT(view)}</script></body></html>`
export const apply_script = (view) => `window.dominux_apply(${json_text(view)})`
