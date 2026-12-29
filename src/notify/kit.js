import { FIELD_KINDS } from '../tray/provider.js'
import { escape_html, FONT_STACK, menu_document, theme_vars } from '../tray/kit.js'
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

const BODY_COLUMNS = 40
const MAX_LINES = 8
const CHROME = 22 + 2 + 48 + 16
const TITLE_HEIGHT = 21.5, ROW_GAP = 2, FIELD_GAP = 10, SECTION_SEP = 17, FIELD_PAD = 16
const ROW_ONE_LINE = 36, ROW_TWO_LINE = 44.85, FIELD_ONE_LINE = 49.5, FIELD_TWO_LINE = 67.15
const detail_of = (entry) => String(entry.detail ?? entry.subtitle ?? '')
const item_height = (entry) =>
  FIELD_KINDS.includes(entry.kind)
    ? (detail_of(entry) === '' ? FIELD_ONE_LINE : FIELD_TWO_LINE)
    : (detail_of(entry) === '' ? ROW_ONE_LINE : ROW_TWO_LINE)
const section_height = (section) => {
  const fields = section.items.some((entry) => FIELD_KINDS.includes(entry.kind))
  const gap = fields ? FIELD_GAP : ROW_GAP
  const children = (section.title === '' ? 0 : 1) + section.items.length
  const items = section.items.reduce((total, entry) => total + item_height(entry), 0)
  const title = section.title === '' ? 0 : TITLE_HEIGHT
  return title + items + Math.max(0, children - 1) * gap + (fields ? FIELD_PAD : 0)
}
export const centre_height = (model) =>
  Math.ceil(
    CHROME + model.sections.reduce((total, section, index) =>
      total + section_height(section) + (index === 0 ? 0 : SECTION_SEP), 0),
  )
const action_rows = (actions) => actions.filter((action) => action.key !== DEFAULT_ACTION && action.label !== '')
const body_text = (body) => String(body ?? '').replace(/<[^>]*>/g, '')
const body_lines = (body) => {
  const text = body_text(body)
  return text === '' ? 0 : Math.min(MAX_LINES, Math.max(1, Math.ceil(text.length / BODY_COLUMNS)))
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
  `<header>${header_icon(notification)}<span class="app">${
    escape_html(notification.app_name)
  }</span><button type="button" class="close" data-action="${DISMISS_ACTION}" aria-label="Dismiss">✕</button></header>`
const summary_html = (notification) =>
  notification.summary === '' ? '' : `<h1>${escape_html(notification.summary)}</h1>`
const body_html = (notification) => notification.body === '' ? '' : `<div class="body">${notification.body}</div>`
const button_html = (action, index) =>
  `<button type="button" class="act${index === 0 ? ' primary' : ''}" data-action="${escape_html(action.key)}">${
    escape_html(action.label)
  }</button>`
const actions_html = (notification) => {
  const rows = action_rows(notification.actions)
  return rows.length === 0 ? '' : `<div class="acts">${rows.map(button_html).join('')}</div>`
}
const prompt_of = (notification) => notification.prompt ?? null
const prompt_buttons = (notification, prompt) =>
  `<div class="acts"><button type="button" class="act primary" data-action="notify:submit:${notification.id}">${
    escape_html(prompt.submit_label)
  }</button>` +
  `<button type="button" class="act" data-action="${DISMISS_ACTION}">${escape_html(prompt.cancel_label)}</button></div>`
const prompt_html = (notification) => {
  const prompt = prompt_of(notification)
  if (prompt === null) return ''
  const type = prompt.kind === 'secret' ? 'password' : 'text'
  const input = `<input type="${type}" data-field="${escape_html(prompt.name)}" autocomplete="off" spellcheck="false">`
  return `<div class="prompt"><label class="fl">${escape_html(prompt.label)}</label>${input}${
    prompt_buttons(notification, prompt)
  }</div>`
}
const actions_or_prompt = (notification) => prompt_of(notification) === null ? actions_html(notification) : ''
const toast_inner = (notification) =>
  `${header_html(notification)}${summary_html(notification)}${body_html(notification)}${prompt_html(notification)}${
    actions_or_prompt(notification)
  }`
export const render_toast = (notification) => `<div class="toast" role="alert">${toast_inner(notification)}</div>`

const STYLE = `
:root{${'${theme_vars(theme)}'}--font:${FONT_STACK}}*{box-sizing:border-box}html,body{margin:0;padding:0;background:transparent;overflow:hidden}body{font-family:var(--font);font-size:12.5px;line-height:1.35;color:var(--text);-webkit-font-smoothing:antialiased}
.toast{width:${TOAST_WIDTH}px;background:var(--panel);border:1px solid var(--border);border-radius:12px;box-shadow:inset 0 1px 0 rgba(255,255,255,.06);overflow:hidden;padding:${TOAST_PAD}px;animation:rise 120ms ease-out}@keyframes rise{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}@media (prefers-reduced-motion:reduce){.toast{animation:none}}
header{display:flex;align-items:center;gap:8px;height:${TOAST_HEADER}px}.app-ico{flex:none;width:16px;height:16px;border-radius:3px;object-fit:contain;display:inline-flex;align-items:center;justify-content:center}.app-ico.mono{background:rgba(255,255,255,.08);color:var(--dim);font-size:10px;font-weight:700}.app{flex:1;min-width:0;font-size:10.5px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.close{width:20px;height:20px;border:0;border-radius:5px;background:transparent;color:var(--dim);font-size:11px;cursor:pointer}.close:hover{background:rgba(255,255,255,.07);color:var(--text)}
h1{margin:2px 0;font-size:13px;font-weight:600;line-height:1.3;color:var(--text);word-wrap:break-word}.body{margin-top:2px;color:var(--text);word-wrap:break-word;max-height:${
  MAX_LINES * TOAST_LINE
}px;overflow:hidden}.body a{color:var(--accent);text-decoration:none}.body b{font-weight:700}.body i{font-style:italic}.body u{text-decoration:underline}
.acts{display:flex;gap:6px;margin-top:8px}.prompt{display:flex;flex-direction:column;gap:5px;margin-top:8px}.prompt .fl{font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--dim)}.prompt input{width:100%;height:28px;padding:0 8px;border:1px solid var(--border);border-radius:6px;background:rgba(255,255,255,.05);color:var(--text);font:inherit}.prompt input:focus{border-color:var(--accent);outline:none}
.act{flex:1;min-height:26px;padding:4px 8px;border:1px solid var(--border);border-radius:7px;background:transparent;color:var(--text);font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.act:hover{background:rgba(255,255,255,.06)}.act.primary{border-color:var(--accent);color:var(--accent)}
`
const style = (theme) => STYLE.replace('${theme_vars(theme)}', theme_vars(theme))
const CLIENT = `
const send=(m)=>{const b=window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.dominux;const body=JSON.stringify(m);if(b)b.postMessage(body);else if(window.dominux_send)window.dominux_send(body)};const fields_of=(n)=>{const s=n.closest('.prompt');const f={};if(s===null)return f;for(const i of s.querySelectorAll('[data-field]'))f[i.dataset.field]=i.value;return f}
document.addEventListener('click',(e)=>{const a=e.target.closest('[data-action]');if(a!==null){e.preventDefault();send({type:'action',action:a.dataset.action,fields:fields_of(a)})}else if(e.target.closest('.toast')!==null)send({type:'action',action:'',fields:{}})});document.addEventListener('keydown',(e)=>{if(e.key==='Escape'){send({type:'dismiss'});return}if(e.key!=='Enter')return;const p=e.target.closest('.prompt');const s=p===null?null:p.querySelector('[data-action^="notify:submit:"]');if(s!==null){e.preventDefault();s.click()}})
const report=()=>send({type:'size',width:Math.ceil(document.body.scrollWidth),height:Math.ceil(document.body.scrollHeight)});const noop=()=>{};requestAnimationFrame(()=>requestAnimationFrame(report));if(document.fonts!==undefined)document.fonts.ready.then(report).catch(noop)
`
export const toast_document = (notification, theme = {}) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${
    escape_html(notification.summary || notification.app_name)
  }</title><style>${style(theme)}</style></head><body>${
    render_toast(notification)
  }<script>${CLIENT}</script></body></html>`
export const centre_document = (model, theme = {}) => menu_document(model, theme)
