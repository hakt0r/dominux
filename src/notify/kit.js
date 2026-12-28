// kit — one self-contained HTML toast, drawn in the tray menu's visual language.
// It only renders; every click, dismissal and resize travels back as a message.

import { DEFAULT_THEME } from '../bar/theme.js'
import { FONT_STACK, escape_html, menu_document, menu_metrics } from '../tray/kit.js'

export const TOAST_WIDTH = 320
export const TOAST_GAP = 12
export const TOAST_OFFSET = 8
export const TOAST_PAD = 10
export const TOAST_HEADER = 24
export const TOAST_SUMMARY = 18
export const TOAST_LINE = 17
export const TOAST_BUTTON = 30
export const TOAST_FIELD = 46
export const CENTRE_WIDTH = 340
export const DEFAULT_ACTION = 'default'
export const DISMISS_ACTION = '__dismiss'

const FIELD_KINDS = Object.freeze(['input', 'secret', 'select'])

const section_rows = (section) =>
  (section.title === '' ? 0 : 1) +
  section.items.reduce((count, entry) => count + (FIELD_KINDS.includes(entry.kind) ? 2 : 1), 0)

export const centre_height = (model) => {
  const metrics = menu_metrics(1000)
  const rows = model.sections.reduce((count, section) => count + section_rows(section), 0)
  const footer = model.footer === '' ? 0 : metrics.footer
  return metrics.header + rows * metrics.row + model.sections.length * metrics.section_pad + footer
}

const BODY_COLUMNS = 40
const MAX_LINES = 8

const action_rows = (actions) => actions.filter((action) => action.key !== DEFAULT_ACTION && action.label !== '')

const body_text = (body) => String(body ?? '').replace(/<[^>]*>/g, '')

const body_lines = (body) => {
  const text = body_text(body)
  if (text === '') return 0
  return Math.min(MAX_LINES, Math.max(1, Math.ceil(text.length / BODY_COLUMNS)))
}

export const toast_width = () => TOAST_WIDTH

export const toast_height = (notification) => {
  const summary = notification.summary === '' ? 0 : TOAST_SUMMARY
  const prompt = notification.prompt ?? null
  const fields = prompt === null ? 0 : TOAST_FIELD + TOAST_BUTTON + 8
  const buttons = prompt !== null || action_rows(notification.actions).length === 0 ? 0 : TOAST_BUTTON + 8
  return TOAST_HEADER + TOAST_PAD * 2 + summary + body_lines(notification.body) * TOAST_LINE + fields + buttons
}

export const toast_position = (display = {}, width = TOAST_WIDTH, index = 0) => {
  const screen = Number(display.width) || TOAST_WIDTH + TOAST_GAP * 2
  return Object.freeze({
    x: Math.max(0, Math.round(screen - width - TOAST_GAP)),
    y: TOAST_GAP + Math.max(0, Math.trunc(Number(index)) || 0) * TOAST_OFFSET,
  })
}

const monogram_of = (notification) => {
  const name = String(notification.app_name ?? '').trim()
  return name === '' ? '' : Array.from(name)[0].toUpperCase()
}

const header_icon = (notification) => {
  const uri = String(notification.icon?.data_uri ?? '')
  if (uri !== '') return `<img class="app-ico" src="${escape_html(uri)}" alt="">`
  const mono = monogram_of(notification)
  return mono === '' ? '' : `<span class="app-ico mono" aria-hidden="true">${escape_html(mono)}</span>`
}

const header_html = (notification) =>
  `<header>${header_icon(notification)}<span class="app">${escape_html(notification.app_name)}</span><button type="button" class="close" data-action="${DISMISS_ACTION}" aria-label="Dismiss">✕</button></header>`

const summary_html = (notification) =>
  notification.summary === '' ? '' : `<h1>${escape_html(notification.summary)}</h1>`

const body_html = (notification) => (notification.body === '' ? '' : `<div class="body">${notification.body}</div>`)

const button_html = (action, index) =>
  `<button type="button" class="act${index === 0 ? ' primary' : ''}" data-action="${escape_html(action.key)}">${escape_html(action.label)}</button>`

const actions_html = (notification) => {
  const rows = action_rows(notification.actions)
  return rows.length === 0 ? '' : `<div class="acts">${rows.map(button_html).join('')}</div>`
}

const prompt_of = (notification) => notification.prompt ?? null

const prompt_buttons = (notification, prompt) => {
  const submit = `<button type="button" class="act primary" data-action="notify:submit:${notification.id}">` +
    `${escape_html(prompt.submit_label)}</button>`
  const cancel = `<button type="button" class="act" data-action="${DISMISS_ACTION}">` +
    `${escape_html(prompt.cancel_label)}</button>`
  return `<div class="acts">${submit}${cancel}</div>`
}

const prompt_html = (notification) => {
  const prompt = prompt_of(notification)
  if (prompt === null) return ''
  const type = prompt.kind === 'secret' ? 'password' : 'text'
  const input = `<input type="${type}" data-field="${escape_html(prompt.name)}" autocomplete="off" spellcheck="false">`
  return `<div class="prompt"><label class="fl">${escape_html(prompt.label)}</label>${input}` +
    `${prompt_buttons(notification, prompt)}</div>`
}

const actions_or_prompt = (notification) => (prompt_of(notification) === null ? actions_html(notification) : '')

const toast_inner = (notification) =>
  `${header_html(notification)}${summary_html(notification)}${body_html(notification)}${prompt_html(notification)}` +
  actions_or_prompt(notification)

export const render_toast = (notification) => `<div class="toast" role="alert">${toast_inner(notification)}</div>`

const theme_vars = (theme) =>
  Object.entries({ ...DEFAULT_THEME, ...theme })
    .map(([name, value]) => `--${name}:${escape_html(value)};`)
    .join('')

const style = (theme) => `
:root{${theme_vars(theme)}--font:${FONT_STACK}}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:transparent;overflow:hidden}
body{font-family:var(--font);font-size:12.5px;line-height:1.35;color:var(--text);-webkit-font-smoothing:antialiased}
.toast{width:${TOAST_WIDTH}px;background:var(--panel);border:1px solid var(--border);border-radius:10px;box-shadow:0 14px 34px rgba(0,0,0,.55);overflow:hidden;padding:${TOAST_PAD}px;animation:rise 120ms ease-out}
@keyframes rise{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.toast{animation:none}}
header{display:flex;align-items:center;gap:8px;height:${TOAST_HEADER}px}
.app-ico{flex:none;width:16px;height:16px;border-radius:3px;object-fit:contain;display:inline-flex;align-items:center;justify-content:center}
.app-ico.mono{background:rgba(255,255,255,.08);color:var(--dim);font-size:10px;font-weight:700}
.app{flex:1;min-width:0;font-size:10.5px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.close{width:20px;height:20px;border:0;border-radius:5px;background:transparent;color:var(--dim);font-size:11px;cursor:pointer}
.close:hover{background:rgba(255,255,255,.07);color:var(--text)}
h1{margin:2px 0;font-size:13px;font-weight:600;line-height:1.3;color:var(--text);word-wrap:break-word}
.body{margin-top:2px;color:var(--text);word-wrap:break-word;max-height:${MAX_LINES * TOAST_LINE}px;overflow:hidden}
.body a{color:var(--accent);text-decoration:none}
.body b{font-weight:700}
.body i{font-style:italic}
.body u{text-decoration:underline}
.acts{display:flex;gap:6px;margin-top:8px}
.prompt{display:flex;flex-direction:column;gap:5px;margin-top:8px}
.prompt .fl{font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--dim)}
.prompt input{width:100%;height:28px;padding:0 8px;border:1px solid var(--border);border-radius:6px;
background:rgba(255,255,255,.05);color:var(--text);font:inherit}
.prompt input:focus{border-color:var(--accent);outline:none}
.act{flex:1;min-height:26px;padding:4px 8px;border:1px solid var(--border);border-radius:7px;background:transparent;color:var(--text);font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.act:hover{background:rgba(255,255,255,.06)}
.act.primary{border-color:var(--accent);color:var(--accent)}
`

const CLIENT = `
const send = (message) => {
  const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.dominux
  const body = JSON.stringify(message)
  if (bridge) bridge.postMessage(body)
  else if (window.dominux_send) window.dominux_send(body)
}
const fields_of = (node) => {
  const scope = node.closest('.prompt')
  const fields = {}
  if (scope === null) return fields
  for (const field of scope.querySelectorAll('[data-field]')) fields[field.dataset.field] = field.value
  return fields
}
document.addEventListener('click', (event) => {
  const action = event.target.closest('[data-action]')
  if (action !== null) {
    event.preventDefault()
    send({ type: 'action', action: action.dataset.action, fields: fields_of(action) })
  } else if (event.target.closest('.toast') !== null) {
    send({ type: 'action', action: '', fields: {} })
  }
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { send({ type: 'dismiss' }); return }
  if (event.key !== 'Enter') return
  const prompt = event.target.closest('.prompt')
  const submit = prompt === null ? null : prompt.querySelector('[data-action^="notify:submit:"]')
  if (submit !== null) {
    event.preventDefault()
    submit.click()
  }
})
const report = () => send({ type: 'size', width: Math.ceil(document.body.scrollWidth), height: Math.ceil(document.body.scrollHeight) })
const noop = () => {}
requestAnimationFrame(() => requestAnimationFrame(report))
if (document.fonts !== undefined) document.fonts.ready.then(report).catch(noop)
`

export const toast_document = (notification, theme = {}) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape_html(notification.summary || notification.app_name)}</title><style>${style(theme)}</style></head><body>${render_toast(notification)}<script>${CLIENT}</script></body></html>`

export const centre_document = (model, theme = {}) => menu_document(model, theme)
