import { escape_html } from '../tray/kit.js'; const D_TIMEOUT = 5000; const MAX_ID = 0xffffffff
const D_ACTION = 'default'; const ALLOWED = new Set(['b', 'i', 'u', 'a'])
const UNSAFE = /^\s*(?:javascript|data|vbscript):/i; const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^<>]*)>/
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/i
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }
const TONES = ['accent', 'text', 'dim', 'violet', 'good', 'warn', 'bad']; const ELLIPSIS = '…'; const MAX_APP = 64
const MAX_SUMMARY = 200; const MAX_BODY = 1024; const MAX_BODY_LINES = 12; const MAX_LABEL = 80; const URGENT = 2
export const CLOSE_EXPIRED = 1; export const CLOSE_DISMISSED = 2
const text_of = (v) => String(v ?? ''); const id_of = (v) => Math.trunc(Number(v)) || 0
const clip = (v, max) => { const text = text_of(v); return text.length <= max ? text : `${text.slice(0, max - 1)}${ELLIPSIS}` }
const cap_lines = (v) => { const lines = text_of(v).split('\n')
  return lines.length <= MAX_BODY_LINES ? text_of(v) : lines.slice(0, MAX_BODY_LINES).join('\n')}
const tag_html = (match) => { const [, slash, raw_name, attributes] = match; const name = raw_name.toLowerCase()
  if (!ALLOWED.has(name)) return ''; if (slash === '/') return `</${name}>`; if (name !== 'a') return `<${name}>`
  const found = HREF.exec(attributes); if (found === null) return '<a>'; const href = found[1] ?? found[2] ?? found[3]
  return UNSAFE.test(href) ? '<a>' : `<a href="${escape_html(href)}">`}; export const sanitize_markup = (value) => {
  const text = text_of(value); const tag = new RegExp(TAG.source, 'g'); let out = ''; let last = 0
  let match = tag.exec(text); while (match !== null) {
    out += escape_html(text.slice(last, match.index)) + tag_html(match); last = tag.lastIndex; match = tag.exec(text)}
  return out + escape_html(text.slice(last))}; export const plain_text = (value) =>
  text_of(value).replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ENTITIES[name])
const actions_of = (value) => { const list = Array.isArray(value) ? value : []; const out = []
  for (let i = 0; i + 1 < list.length; i += 2) out.push(Object.freeze({ key: text_of(list[i]), label: text_of(list[i + 1]) }))
  return Object.freeze(out)}
const timeout_of = (v) => { const timeout = Number(v); return Number.isFinite(timeout) ? Math.trunc(timeout) : 0 }
const expires_of = (timeout, created, fallback) => timeout < 0 ? null : created + (timeout === 0 ? fallback : timeout)
const hint_of = (hints, name) => hints instanceof Map ? hints.get(name)
  : hints !== null && typeof hints === 'object' ? hints[name] : undefined
const variant_of = (v) => v instanceof Map && v.has('value') ? v.get('value')
  : v !== null && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v
const urgency_of = (hints) => { const value = Math.trunc(Number(variant_of(hint_of(hints, 'urgency'))))
  return !Number.isFinite(value) || value === 1 ? 1 : value === URGENT ? URGENT : 0}
const tone_of = (tone, urgency) => TONES.includes(tone) ? tone : urgency === URGENT ? 'bad' : 'text'
const prompt_of = (hints) => { const raw = hint_of(hints, 'dominux.prompt')
  if (raw === undefined || raw === null || raw === false) return null
  const spec = raw instanceof Map ? Object.fromEntries(raw) : raw; if (spec === null || typeof spec !== 'object') {
    return Object.freeze({ kind: 'input', name: 'value', label: 'Value', detail: '', submit_label: 'Submit', cancel_label: 'Cancel', key: D_ACTION })
  }; return Object.freeze({ kind: spec.secret === true ? 'secret' : 'input',
    name: clip(spec.name ?? spec.label ?? 'value', MAX_LABEL), label: clip(spec.label ?? spec.name ?? 'Value', MAX_LABEL),
    detail: clip(spec.detail, MAX_LABEL), submit_label: clip(spec.submit_label ?? 'Submit', MAX_LABEL),
    cancel_label: clip(spec.cancel_label ?? 'Cancel', MAX_LABEL), key: text_of(spec.key ?? D_ACTION),})}
const body_of = (value) => sanitize_markup(clip(cap_lines(value), MAX_BODY))
const closed_event = (id, reason) => Object.freeze({ member: 'NotificationClosed', signature: 'uu', body: Object.freeze([id, reason]) })
const action_event = (id, key) => Object.freeze({ member: 'ActionInvoked', signature: 'us', body: Object.freeze([id, key]) })
export const create_model = ({ default_timeout = D_TIMEOUT, start_id = 1 } = {}) => { const stack = []
  const by_id = new Map(); let next_id = Math.max(1, Math.trunc(Number(start_id)) || 1); let seq = 0; let unread = 0
  let newest = null; let revision = 0
  const allocate = () => { const id = next_id; next_id = next_id >= MAX_ID ? 1 : next_id + 1; return id }
  const record_of = (raw, id, created, timeout) => { const urgency = urgency_of(raw.hints); return Object.freeze({
      id, app_name: clip(raw.app_name, MAX_APP), app_icon: text_of(raw.app_icon), icon: raw.icon ?? null,
      summary: clip(raw.summary, MAX_SUMMARY), body: body_of(raw.body), actions: actions_of(raw.actions),
      hints: raw.hints ?? null, urgency, tone: tone_of(raw.tone, urgency), prompt: prompt_of(raw.hints),
      local: raw.local === true, expire_timeout: timeout, created, expires: expires_of(timeout, created, default_timeout),
    })}; const add = (raw = {}, at = 0) => { const created = Number(at) || 0; const replaces = id_of(raw.replaces_id)
    const existing = replaces === 0 ? null : by_id.get(replaces) ?? null
    const id = existing === null ? allocate() : replaces
    const record = record_of(raw, id, created, timeout_of(raw.expire_timeout))
    if (existing === null) stack.unshift(record); else stack.splice(stack.indexOf(existing), 1, record)
    by_id.set(id, record); newest = record; revision += 1; if (raw.silent !== true) { seq += 1; unread += 1 }
    return record}; const close = (id, reason = CLOSE_DISMISSED) => { const record = by_id.get(id_of(id))
    if (record === undefined) return []; by_id.delete(record.id); stack.splice(stack.indexOf(record), 1)
    if (newest === record) newest = stack[0] ?? null; revision += 1
    return [closed_event(record.id, Number(reason) || CLOSE_DISMISSED)]}
  const expire = (at = 0) => stack.filter((record) => record.expires !== null && record.expires <= at).flatMap((record) => close(record.id, CLOSE_EXPIRED))
  const invoke = (id, key) => { const record = by_id.get(id_of(id)); if (record === undefined) return []
    const wanted = key === null || key === undefined ? '' : String(key)
    const action = wanted !== '' ? wanted : record.actions.find((entry) => entry.key === D_ACTION)?.key ?? null
    return action === null ? close(record.id, CLOSE_DISMISSED) : [action_event(record.id, action)]}
  return Object.freeze({ add, close, expire, invoke, mark_seen: () => { unread = 0; return unread },
    get: (id) => by_id.get(id_of(id)) ?? null,
    list: () => Object.freeze([...stack]), top: () => stack[0] ?? null, latest: () => newest,
    get size() { return stack.length }, get seq() { return seq }, get revision() { return revision }, get unread() { return unread },
  })}
