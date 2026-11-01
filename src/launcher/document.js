// document — the launcher page: one static shell plus a renderer that turns a
// view model into markup. `client_render` is shipped to the page by source, so
// the function the tests exercise is the function WebKit runs.

import { DEFAULT_THEME } from '../bar/theme.js'
import { FONT_STACK } from '../tray/kit.js'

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
  const role_name = { object: 'find', action: 'do', indirect: 'with' }
  const row = (entry, index, cursor) => {
    const on = index === cursor ? ' is-on' : ''
    const detail = entry.detail === '' ? '' : `<span class="dt">${esc(entry.detail)}</span>`
    const kind = entry.kind === '' ? '' : `<span class="kd">${esc(entry.kind)}</span>`
    return (
      `<li class="row${on}" data-index="${index}">` +
      `<span class="mono k-${esc(entry.kind)}">${esc(mono(entry.label))}</span>` +
      `<span class="txt"><span class="lb">${esc(entry.label)}</span>${detail}</span>${kind}</li>`
    )
  }
  const pane = (entry) => {
    if (!entry.open) return ''
    const classes = ['pane', entry.active ? 'is-active' : ''].filter(Boolean).join(' ')
    const text = entry.active ? entry.query : entry.chosen
    const field =
      `<div class="field"><span class="role">${esc(role_name[entry.role] ?? entry.role)}</span>` +
      `<span class="q">${esc(text)}</span><span class="caret"></span></div>`
    const rows = entry.active
      ? `<ol class="rows">${entry.rows.map((item, index) => row(item, index, entry.cursor)).join('')}</ol>`
      : ''
    return `<section class="${classes}" data-role="${esc(entry.role)}">${field}${rows}</section>`
  }
  const hints = [
    'enter run · tab actions · esc close',
    'enter run · tab argument · shift+tab back',
    'enter run · shift+tab back · esc close',
  ]
  const stage = Math.max(0, Math.min(Number(view.stage) || 0, 2))
  return (
    '<div class="launcher">' +
    `<header><span class="title">${esc(view.title)}</span><span class="sub">${esc(view.subtitle)}</span></header>` +
    `<main>${view.panes.map(pane).join('')}</main>` +
    `<footer>${esc(hints[stage])}</footer>` +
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
html,body{margin:0;height:100%;overflow:hidden;background:var(--panel);color:var(--text);font-family:var(--font);font-size:13px;line-height:1.3}
.launcher{display:flex;flex-direction:column;height:100vh;border:1px solid var(--border);border-radius:12px;background:linear-gradient(180deg,rgba(255,255,255,.03),transparent),var(--panel);overflow:hidden}
header{display:flex;justify-content:space-between;gap:12px;padding:8px 12px;border-bottom:1px solid var(--border);font-size:10.5px;letter-spacing:.1em;text-transform:uppercase}
header .title{color:var(--accent)}
header .sub{color:var(--dim)}
main{flex:1;display:flex;flex-direction:column;min-height:0}
.pane{display:flex;flex-direction:column;min-height:0}
.pane.is-active{flex:1}
.pane+.pane{border-top:1px solid var(--border)}
.field{display:flex;align-items:center;gap:9px;padding:8px 12px}
.field .role{color:var(--dim);font-size:9.5px;letter-spacing:.14em;text-transform:uppercase}
.field .q{white-space:pre;overflow:hidden;text-overflow:ellipsis}
.pane:not(.is-active) .field .q{color:var(--dim)}
.field .caret{width:7px;height:14px;flex:none;background:var(--accent);animation:blink 1.06s steps(1) infinite}
.pane:not(.is-active) .field .caret{display:none}
@keyframes blink{50%{opacity:0}}
@media (prefers-reduced-motion:reduce){.field .caret{animation:none}}
.rows{margin:0;padding:0 6px 6px;list-style:none;overflow-y:auto;min-height:0}
.row{display:flex;align-items:center;gap:10px;padding:5px 8px;border-radius:7px;cursor:default}
.row.is-on{background:rgba(255,255,255,.07);box-shadow:inset 0 0 0 1px var(--accent)}
.mono{width:20px;height:20px;flex:none;display:grid;place-items:center;border-radius:5px;background:rgba(255,255,255,.06);color:var(--accent);font-size:11px}
.mono.k-host{color:var(--violet)}.mono.k-command{color:var(--good)}.mono.k-folder{color:var(--warn)}
.txt{display:flex;flex-direction:column;min-width:0;flex:1}
.lb{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dt{color:var(--dim);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kd{color:var(--dim);font-size:9.5px;letter-spacing:.1em;text-transform:uppercase}
footer{padding:6px 12px;border-top:1px solid var(--border);color:var(--dim);font-size:10.5px}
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
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${String(view?.title ?? 'dominux')}</title>` +
  `<style>${STYLE(theme)}</style></head><body><div id="app"></div><script>${CLIENT(view)}</script></body></html>`

export const apply_script = (view) => `window.dominux_apply(${json_text(view)})`
