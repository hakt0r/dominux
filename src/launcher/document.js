// document — the launcher page: one static shell plus a renderer that turns a
// view model into markup. `client_render` is shipped to the page by source, so
// the function the tests exercise is the function WebKit runs.

import { DEFAULT_THEME } from '../bar/theme.js'
import { escape_html, FONT_STACK } from '../tray/kit.js'

export const monogram = (label) => {
  const match = /[A-Za-z0-9]/.exec(String(label ?? ''))
  return match === null ? '?' : match[0].toUpperCase()
}

// Self-contained on purpose: it is stringified into the page, so it may only
// use names it declares itself.
export const client_render = (view) => {
  const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => escapes[character])
  const mono = (label) => {
    const match = /[A-Za-z0-9]/.exec(String(label ?? ''))
    return match === null ? '?' : match[0].toUpperCase()
  }
  const stages = ['object', 'action', 'indirect']
  const roles = { object: ['find', 'object'], action: ['do', 'verb'], indirect: ['with', 'argument'] }
  const blank = (role) => ({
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
  // The sentence is three panes whether or not the caller supplied them: a
  // model that hides future stages must still show Find → Do → With.
  const panes_of = (value) => stages.map((role, at) => value.panes?.[at] ?? blank(role))
  const icon_of = (entry) => (String(entry.icon ?? '') === '' ? mono(entry.label) : String(entry.icon))
  const row = (entry, index, cursor) => {
    const on = index === cursor ? ' is-on' : ''
    const detail = entry.detail === '' ? '' : `<span class="dt">${esc(entry.detail)}</span>`
    const kind = entry.kind === '' ? '' : `<span class="chip">${esc(entry.kind)}</span>`
    const hint = entry.hint ? `<span class="hint">${esc(entry.hint)}</span>` : ''
    return (
      `<li class="row${on}" data-index="${index}">` +
      `<span class="mono k-${esc(entry.kind)}">${esc(icon_of(entry))}</span>` +
      `<span class="txt"><span class="lb">${esc(entry.label)}</span>${detail}</span>${kind}${hint}</li>`
    )
  }
  const form_row = (field, index, active) => {
    const on = index === active ? ' is-on' : ''
    const value = field.secret ? '•'.repeat(String(field.value).length) : field.value
    const caret = index === active ? '<span class="caret"></span>' : ''
    return (
      `<li class="row form${on}" data-index="${index}">` +
      `<span class="lb">${esc(field.label)}</span><span class="q">${esc(value)}</span>${caret}</li>`
    )
  }
  const pane = (entry, index) => {
    const [role, placeholder] = roles[entry.role] ?? [entry.role, '']
    const classes = ['pane', entry.active ? 'is-active' : entry.pending ? 'is-pending' : 'is-done'].join(' ')
    const open = entry.open === false ? ' is-closed' : ''
    const text = entry.active ? entry.query : entry.chosen
    const ghost = text === '' && entry.pending
    const arrow = index < 2 ? '<span class="arrow">→</span>' : ''
    const field =
      `<div class="field"><span class="role">${esc(role)}</span>` +
      `<span class="q${ghost ? ' is-ghost' : ''}">${esc(ghost ? placeholder : text)}</span>` +
      `<span class="caret"></span>${arrow}</div>`
    const rows = entry.form
      ? `<ol class="rows form">${entry.form.fields
          .map((item, at) => form_row(item, at, entry.form.index))
          .join('')}</ol>`
      : (entry.rows ?? []).length === 0
        ? ''
        : `<ol class="rows">${(entry.rows ?? []).map((item, at) => row(item, at, entry.cursor)).join('')}</ol>`
    return `<section class="${classes}${open}" data-role="${esc(entry.role)}">${field}${rows}</section>`
  }
  const hints = [
    'enter run/browse · tab verbs · esc close',
    'enter run · tab argument · shift+tab back',
    'enter run · shift+tab back · esc close',
  ]
  const stage = Math.max(0, Math.min(Number(view.stage) || 0, 2))
  const panes = panes_of(view)
  const forming = panes[1]?.form != null
  const hint = forming ? 'enter submit · tab field · esc cancel' : hints[stage]
  return (
    `<div class="launcher" data-stage="${stage}">` +
    `<header><span class="title">${esc(view.title)}</span><span class="sub">${esc(view.subtitle)}</span></header>` +
    `<main class="sentence">${panes.map(pane).join('')}</main>` +
    `<footer>${esc(hint)}</footer>` +
    '</div>'
  )
}

const theme_vars = (theme) =>
  Object.entries({ ...DEFAULT_THEME, ...theme })
    .map(([name, value]) => `--${name}:${String(value)};`)
    .join('')

const STYLE = (theme) => `
:root{${theme_vars(theme)}--font:${FONT_STACK}}
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:transparent;color:var(--text);font-family:var(--font);font-size:13px;line-height:1.3}
::selection{background:rgba(34,211,238,.28);color:var(--text)}
#app{height:100%}
.launcher{display:flex;flex-direction:column;height:100%;border:1px solid var(--border);border-radius:14px;background:linear-gradient(180deg,rgba(255,255,255,.045),rgba(255,255,255,0) 42%),var(--panel);box-shadow:0 24px 60px -18px rgba(0,0,0,.7),inset 0 1px 0 rgba(255,255,255,.05);overflow:hidden}
header{display:flex;justify-content:space-between;gap:12px;padding:9px 14px;border-bottom:1px solid var(--border);font-size:10.5px;letter-spacing:.1em;text-transform:uppercase}
header .title{color:var(--accent);opacity:.9}
header .sub{color:var(--dim)}
main{flex:1;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-template-rows:auto minmax(0,1fr);min-height:0;overflow:hidden}
.pane{display:contents}
.pane:nth-of-type(1)>.field{grid-column:1}
.pane:nth-of-type(2)>.field{grid-column:2}
.pane:nth-of-type(3)>.field{grid-column:3}
.pane.is-pending .field{opacity:.7}
.field{grid-row:1;display:flex;align-items:center;gap:9px;min-width:0;padding:8px 14px;border-right:1px solid var(--border);border-bottom:1px solid var(--border)}
.pane:nth-of-type(3)>.field{border-right:0}
.field .role{flex:none;padding:1px 6px;border-radius:5px;background:transparent;box-shadow:inset 0 0 0 1px var(--border);color:var(--dim);font-size:9.5px;letter-spacing:.14em;text-transform:uppercase}
.pane.is-active .field .role{box-shadow:inset 0 0 0 1px var(--accent);color:var(--accent)}
.pane.is-done .field .q{color:var(--text);opacity:.78}
.field .q{flex:1;white-space:pre;overflow:hidden;text-overflow:ellipsis}
.pane:not(.is-active) .field .q{color:var(--dim)}
.field .q.is-ghost{color:var(--dim);opacity:.55;font-style:italic}
.field .caret{width:7px;height:14px;flex:none;background:var(--accent);opacity:.85;animation:blink 1.06s steps(1) infinite}
.pane:not(.is-active) .field .caret{visibility:hidden}
.field .arrow{flex:none;color:var(--dim);opacity:.7;font-size:11px}
@keyframes blink{50%{opacity:0}}
@media (prefers-reduced-motion:reduce){.field .caret{animation:none}}
.rows{grid-row:2;grid-column:1/-1;margin:0;padding:6px 8px 8px;list-style:none;overflow-y:auto;overflow-x:hidden;min-height:0;overscroll-behavior:contain}
.rows::-webkit-scrollbar{width:6px}
.rows::-webkit-scrollbar-thumb{background:var(--border);border-radius:3px}
.rows::-webkit-scrollbar-track{background:transparent}
.row{display:flex;align-items:center;gap:10px;padding:5px 10px;border-radius:7px;cursor:default}
.row.is-on{background:rgba(255,255,255,.06)!important;box-shadow:inset 2px 0 0 var(--accent),inset 0 0 0 1px rgba(255,255,255,.05);border-radius:7px}
.row.form .q{flex:1;white-space:pre;overflow:hidden;text-overflow:ellipsis}
.row.form .caret{width:7px;height:14px;flex:none;background:var(--accent)}
.mono{width:20px;height:20px;flex:none;display:grid;place-items:center;border-radius:5px;background:rgba(255,255,255,.06);color:var(--accent);font-size:11px}
.mono.k-host{color:var(--violet)}.mono.k-command{color:var(--good)}.mono.k-folder{color:var(--warn)}.mono.k-collection{color:var(--neon)}
.txt{display:flex;flex-direction:column;min-width:0;flex:1}
.lb{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dt{color:var(--dim);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chip{flex:none;padding:1px 6px;border-radius:4px;background:rgba(255,255,255,.05);color:var(--dim);font-size:9.5px;letter-spacing:.1em;text-transform:uppercase}
.hint{flex:none;color:var(--accent);font-size:10px;opacity:.75}
footer{padding:7px 14px;border-top:1px solid var(--border);color:var(--dim);font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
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
const apply = (view) => {
  const host = document.getElementById('app')
  if (host !== null) host.innerHTML = render(view)
}
window.dominux_apply = (value) => apply(typeof value === 'string' ? JSON.parse(value) : value)
document.addEventListener('click', (event) => {
  const row = event.target.closest('.row')
  const pane = event.target.closest('.pane')
  if (row === null || pane === null || !pane.classList.contains('is-active')) return
  send({ type: 'select', index: Number(row.dataset.index) })
})
document.addEventListener('dblclick', (event) => {
  if (event.target.closest('.row') === null) return
  send({ type: 'run' })
})
apply(${json_text(view)});
`

export const launcher_document = (view, theme = {}) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape_html(view?.title ?? 'dominux')}</title>` +
  `<style>${STYLE(theme)}</style></head><body><div id="app"></div><script>${CLIENT(view)}</script></body></html>`

export const apply_script = (view) => `window.dominux_apply(${json_text(view)})`
