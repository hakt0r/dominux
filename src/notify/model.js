// model — the notification stack. Pure state: no bus, no popup, no clock. Every
// mutator returns the signals the service must emit, so the wire layer stays
// separate from the queue.

import { escape_html } from '../tray/kit.js'

const DEFAULT_TIMEOUT = 5000
const MAX_ID = 0xffffffff
const DEFAULT_ACTION = 'default'
const ALLOWED_TAGS = new Set(['b', 'i', 'u', 'a'])
const UNSAFE_SCHEME = /^\s*(?:javascript|data|vbscript):/i
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^<>]*)>/
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/i
const ENTITIES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })
const TONES = Object.freeze(['accent', 'text', 'dim', 'violet', 'good', 'warn', 'bad'])
const PROMPT_HINT = 'dominux.prompt'
const ELLIPSIS = '…'
const MAX_APP = 64
const MAX_SUMMARY = 200
const MAX_BODY = 1024
const MAX_BODY_LINES = 12
const MAX_LABEL = 80
const URGENT = 2

export const CLOSE_EXPIRED = 1
export const CLOSE_DISMISSED = 2
export const CLOSE_REQUESTED = 3

const text_of = (value) => String(value ?? '')
const id_of = (value) => Math.trunc(Number(value)) || 0

const clip = (value, max) => {
  const text = text_of(value)
  return text.length <= max ? text : `${text.slice(0, max - 1)}${ELLIPSIS}`
}

const cap_lines = (value) => {
  const lines = text_of(value).split('\n')
  return lines.length <= MAX_BODY_LINES ? text_of(value) : lines.slice(0, MAX_BODY_LINES).join('\n')
}

const safe_href = (href) => (UNSAFE_SCHEME.test(href) ? null : href)

const href_of = (attributes) => {
  const match = HREF.exec(attributes)
  if (match === null) return null
  return safe_href(match[1] ?? match[2] ?? match[3])
}

const open_tag = (name, attributes) => {
  if (!ALLOWED_TAGS.has(name)) return ''
  if (name !== 'a') return `<${name}>`
  const href = href_of(attributes)
  return href === null ? '<a>' : `<a href="${escape_html(href)}">`
}

const tag_html = (match) => {
  const [, slash, raw_name, attributes] = match
  const name = raw_name.toLowerCase()
  if (slash === '/') return ALLOWED_TAGS.has(name) ? `</${name}>` : ''
  return open_tag(name, attributes)
}

export const sanitize_markup = (value) => {
  const text = text_of(value)
  const tag = new RegExp(TAG.source, 'g')
  let out = ''
  let last = 0
  let match = tag.exec(text)
  while (match !== null) {
    out += escape_html(text.slice(last, match.index))
    out += tag_html(match)
    last = tag.lastIndex
    match = tag.exec(text)
  }
  return out + escape_html(text.slice(last))
}

export const plain_text = (value) =>
  text_of(value)
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ENTITIES[name])

const actions_of = (value) => {
  const list = Array.isArray(value) ? value : []
  const out = []
  for (let index = 0; index + 1 < list.length; index += 2)
    out.push(Object.freeze({ key: text_of(list[index]), label: text_of(list[index + 1]) }))
  return Object.freeze(out)
}

const timeout_of = (value) => {
  const timeout = Number(value)
  return Number.isFinite(timeout) ? Math.trunc(timeout) : 0
}

const expires_of = (timeout, created, default_timeout) => {
  if (timeout < 0) return null
  return created + (timeout === 0 ? default_timeout : timeout)
}

const hint_of = (hints, name) => {
  if (hints instanceof Map) return hints.get(name)
  if (hints === null || typeof hints !== 'object') return undefined
  return hints[name]
}

const variant_of = (value) => {
  if (value instanceof Map && value.has('value')) return value.get('value')
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && 'value' in value) return value.value
  return value
}

const urgency_of = (hints) => {
  const value = Math.trunc(Number(variant_of(hint_of(hints, 'urgency'))))
  if (!Number.isFinite(value) || value === 1) return 1
  return value === URGENT ? URGENT : 0
}

const tone_of = (tone, urgency) => {
  if (TONES.includes(tone)) return tone
  return urgency === URGENT ? 'bad' : 'text'
}

const default_prompt = () =>
  Object.freeze({
    kind: 'input',
    name: 'value',
    label: 'Value',
    detail: '',
    submit_label: 'Submit',
    cancel_label: 'Cancel',
    key: DEFAULT_ACTION,
  })

const prompt_of = (hints) => {
  const raw = hint_of(hints, PROMPT_HINT)
  if (raw === undefined || raw === null || raw === false) return null
  const spec = raw instanceof Map ? Object.fromEntries(raw) : raw
  if (spec === null || typeof spec !== 'object') return default_prompt()
  return Object.freeze({
    kind: spec.secret === true ? 'secret' : 'input',
    name: clip(spec.name ?? spec.label ?? 'value', MAX_LABEL),
    label: clip(spec.label ?? spec.name ?? 'Value', MAX_LABEL),
    detail: clip(spec.detail, MAX_LABEL),
    submit_label: clip(spec.submit_label ?? 'Submit', MAX_LABEL),
    cancel_label: clip(spec.cancel_label ?? 'Cancel', MAX_LABEL),
    key: text_of(spec.key ?? DEFAULT_ACTION),
  })
}

const body_of = (value) => sanitize_markup(clip(cap_lines(value), MAX_BODY))

const closed_event = (id, reason) =>
  Object.freeze({ member: 'NotificationClosed', signature: 'uu', body: Object.freeze([id, reason]) })

const action_event = (id, key) =>
  Object.freeze({ member: 'ActionInvoked', signature: 'us', body: Object.freeze([id, key]) })

export const create_model = ({ default_timeout = DEFAULT_TIMEOUT, start_id = 1 } = {}) => {
  const stack = []
  const by_id = new Map()
  let next_id = Math.max(1, Math.trunc(Number(start_id)) || 1)
  let seq = 0
  let unread = 0
  let newest = null
  let revision = 0

  const allocate = () => {
    const id = next_id
    next_id = next_id >= MAX_ID ? 1 : next_id + 1
    return id
  }

  const record_of = (raw, id, created, timeout) => {
    const urgency = urgency_of(raw.hints)
    return Object.freeze({
      id,
      app_name: clip(raw.app_name, MAX_APP),
      app_icon: text_of(raw.app_icon),
      icon: raw.icon ?? null,
      summary: clip(raw.summary, MAX_SUMMARY),
      body: body_of(raw.body),
      actions: actions_of(raw.actions),
      hints: raw.hints ?? null,
      urgency,
      tone: tone_of(raw.tone, urgency),
      prompt: prompt_of(raw.hints),
      local: raw.local === true,
      expire_timeout: timeout,
      created,
      expires: expires_of(timeout, created, default_timeout),
    })
  }

  const add = (raw = {}, at = 0) => {
    const created = Number(at) || 0
    const timeout = timeout_of(raw.expire_timeout)
    const replaces = id_of(raw.replaces_id)
    const existing = replaces === 0 ? null : by_id.get(replaces) ?? null
    const id = existing === null ? allocate() : replaces
    const record = record_of(raw, id, created, timeout)
    if (existing === null) stack.unshift(record)
    else stack.splice(stack.indexOf(existing), 1, record)
    by_id.set(id, record)
    newest = record
    revision += 1
    if (raw.silent !== true) {
      seq += 1
      unread += 1
    }
    return record
  }

  const close = (id, reason = CLOSE_DISMISSED) => {
    const record = by_id.get(id_of(id))
    if (record === undefined) return []
    by_id.delete(record.id)
    stack.splice(stack.indexOf(record), 1)
    if (newest === record) newest = stack[0] ?? null
    revision += 1
    return [closed_event(record.id, Number(reason) || CLOSE_DISMISSED)]
  }

  const expire = (at = 0) => {
    const due = stack.filter((record) => record.expires !== null && record.expires <= at)
    return due.flatMap((record) => close(record.id, CLOSE_EXPIRED))
  }

  const action_key = (record, key) => {
    const wanted = key === null || key === undefined ? '' : String(key)
    if (wanted !== '') return wanted
    const match = record.actions.find((entry) => entry.key === DEFAULT_ACTION)
    return match === undefined ? null : match.key
  }

  const invoke = (id, key) => {
    const record = by_id.get(id_of(id))
    if (record === undefined) return []
    const action = action_key(record, key)
    return action === null ? close(record.id, CLOSE_DISMISSED) : [action_event(record.id, action)]
  }

  const mark_seen = () => {
    unread = 0
    return unread
  }

  return Object.freeze({
    add,
    close,
    expire,
    invoke,
    mark_seen,
    get: (id) => by_id.get(id_of(id)) ?? null,
    list: () => Object.freeze([...stack]),
    top: () => stack[0] ?? null,
    latest: () => newest,
    get size() {
      return stack.length
    },
    get seq() {
      return seq
    },
    get revision() {
      return revision
    },
    get unread() {
      return unread
    },
  })
}
