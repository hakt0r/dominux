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

export const CLOSE_EXPIRED = 1
export const CLOSE_DISMISSED = 2
export const CLOSE_REQUESTED = 3

const text_of = (value) => String(value ?? '')
const id_of = (value) => Math.trunc(Number(value)) || 0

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

const closed_event = (id, reason) =>
  Object.freeze({ member: 'NotificationClosed', signature: 'uu', body: Object.freeze([id, reason]) })

const action_event = (id, key) =>
  Object.freeze({ member: 'ActionInvoked', signature: 'us', body: Object.freeze([id, key]) })

export const create_model = ({ default_timeout = DEFAULT_TIMEOUT, start_id = 1 } = {}) => {
  const stack = []
  const by_id = new Map()
  let next_id = Math.max(1, Math.trunc(Number(start_id)) || 1)

  const allocate = () => {
    const id = next_id
    next_id = next_id >= MAX_ID ? 1 : next_id + 1
    return id
  }

  const record_of = (raw, id, created, timeout) =>
    Object.freeze({
      id,
      app_name: text_of(raw.app_name),
      app_icon: text_of(raw.app_icon),
      summary: text_of(raw.summary),
      body: sanitize_markup(raw.body),
      actions: actions_of(raw.actions),
      hints: raw.hints ?? null,
      expire_timeout: timeout,
      created,
      expires: expires_of(timeout, created, default_timeout),
    })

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
    return record
  }

  const close = (id, reason = CLOSE_DISMISSED) => {
    const record = by_id.get(id_of(id))
    if (record === undefined) return []
    by_id.delete(record.id)
    stack.splice(stack.indexOf(record), 1)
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

  return Object.freeze({
    add,
    close,
    expire,
    invoke,
    get: (id) => by_id.get(id_of(id)) ?? null,
    list: () => Object.freeze([...stack]),
    top: () => stack[0] ?? null,
    get size() {
      return stack.length
    },
  })
}
