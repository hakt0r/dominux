// centre — the state behind the notification centre: selection/context, prompt
// answers and the provider. It mutates the model and returns errors as values;
// the service owns the toast window and the bus.

import { CLOSE_DISMISSED } from './model.js'
import { create_notify_provider, summary_of } from './provider.js'

const DEFAULT_ACTION = 'default'
const DISMISS = /^notify:dismiss:(\d+)$/
const OPEN = /^notify:open:(\d+)$/
const CONTEXT = /^notify:context:(\d+)$/
const ACTION = /^notify:action:(\d+):(.*)$/
const SUBMIT = /^notify:submit:(\d+)$/

const ask_prompt = (spec) => ({
  label: spec.label ?? 'Value',
  secret: spec.secret === true,
  submit_label: spec.actions?.[0]?.label ?? 'Confirm',
  cancel_label: spec.actions?.[1]?.label ?? 'Cancel',
  key: spec.actions?.[0]?.key ?? DEFAULT_ACTION,
})

const collect = (fields, prompt) =>
  Object.freeze({ [prompt.name]: String(fields?.[prompt.name] ?? '') })

const submit_key = (record, prompt) => {
  if (record.actions.some((action) => action.key === prompt.key)) return prompt.key
  return record.actions.length === 0 ? null : record.actions[0].key
}

export const create_centre = ({ model, emit, now = Date.now }) => {
  const asks = new Map()
  let context = ''
  let selected = ''
  let failure = ''
  let revision = 0

  const bump = () => {
    revision += 1
    return revision
  }

  const revision_of = () => `${model.revision}:${revision}`

  const read = () => ({
    list: model.list(),
    count: model.size,
    unread: model.unread,
    seq: model.seq,
    latest: model.latest(),
    context,
    selected,
    failure,
    at: Number(now()) || 0,
  })

  const forget = (id) => {
    if (selected === id) selected = ''
    if (context === id) context = ''
  }

  const settle = (record, value) => {
    const resolve = asks.get(record.id)
    if (resolve === undefined) return false
    asks.delete(record.id)
    resolve(value)
    return true
  }

  const close = (record, reason = CLOSE_DISMISSED) => {
    if (record === null) return false
    const events = model.close(record.id, reason)
    if (events.length === 0) return false
    settle(record, null)
    if (!record.local) emit(events)
    forget(record.id)
    bump()
    return true
  }

  const answer = (record, fields) => {
    if (record === null) return null
    const resolve = asks.get(record.id)
    if (resolve !== undefined) asks.delete(record.id)
    const events = model.close(record.id, CLOSE_DISMISSED)
    if (!record.local) emit(events)
    forget(record.id)
    bump()
    if (resolve !== undefined) resolve(fields === null ? null : collect(fields, record.prompt))
    return null
  }

  const close_all = () => {
    const records = model.list()
    let closed = 0
    for (const record of records) if (close(record, CLOSE_DISMISSED)) closed += 1
    selected = ''
    context = ''
    failure = ''
    return closed
  }

  const flush_asks = () => {
    const pending = [...asks.values()]
    asks.clear()
    for (const resolve of pending) resolve(null)
    return pending.length
  }

  const ask = (spec = {}) => {
    const record = model.add(
      {
        app_name: spec.app ?? 'dominux',
        summary: spec.title ?? '',
        body: spec.body ?? '',
        tone: spec.tone,
        expire_timeout: -1,
        local: true,
        silent: true,
        hints: { 'dominux.prompt': ask_prompt(spec) },
      },
      now(),
    )
    const pending = Promise.withResolvers()
    asks.set(record.id, pending.resolve)
    return pending.promise
  }

  const last_ask = () => {
    let record = null
    for (const id of asks.keys()) record = model.get(id) ?? record
    return record
  }

  const active = () => last_ask() ?? model.top()

  const mark_seen = () => {
    bump()
    return model.mark_seen()
  }

  const submit = (id, fields) => {
    const record = model.get(id)
    if (record === null) return new Error(`no such notification: ${id}`)
    if (record.prompt === null) return new Error(`notification ${id} has no prompt`)
    if (record.local) return answer(record, fields)
    const key = submit_key(record, record.prompt)
    if (key !== null) emit(model.invoke(record.id, key))
    return answer(record, null)
  }

  const invoke = (id, key) => {
    const record = model.get(id)
    if (record === null) return new Error(`no such notification: ${id}`)
    emit(model.invoke(record.id, key))
    return null
  }

  const dismiss_one = (id) => {
    const record = model.get(id)
    if (record === null) return new Error(`no such notification: ${id}`)
    close(record, CLOSE_DISMISSED)
    return null
  }

  const open_one = (id) => {
    const record = model.get(id)
    if (record === null) return new Error(`no such notification: ${id}`)
    if (record.actions.some((action) => action.key === DEFAULT_ACTION)) {
      emit(model.invoke(record.id, DEFAULT_ACTION))
      close(record, CLOSE_DISMISSED)
      return null
    }
    selected = selected === id ? '' : id
    context = ''
    return null
  }

  const context_one = (id) => {
    if (model.get(id) === null) return new Error(`no such notification: ${id}`)
    context = context === id ? '' : id
    selected = ''
    return null
  }

  const seen = () => {
    model.mark_seen()
    return null
  }

  const dismiss_all = () => {
    close_all()
    return null
  }

  const apply = (text, fields) => {
    if (text === 'notify:seen') return seen()
    if (text === 'notify:dismiss-all') return dismiss_all()
    const dismiss = DISMISS.exec(text)
    if (dismiss !== null) return dismiss_one(Number(dismiss[1]))
    const open = OPEN.exec(text)
    if (open !== null) return open_one(Number(open[1]))
    const context_match = CONTEXT.exec(text)
    if (context_match !== null) return context_one(Number(context_match[1]))
    const action = ACTION.exec(text)
    if (action !== null) return invoke(Number(action[1]), action[2])
    const submit_match = SUBMIT.exec(text)
    if (submit_match !== null) return submit(Number(submit_match[1]), fields)
    return new Error(`unknown action: ${text}`)
  }

  const perform = async (action, fields = null) => {
    const text = String(action ?? '')
    const outcome = apply(text, fields ?? null)
    failure = outcome instanceof Error ? outcome.message : ''
    bump()
    return outcome
  }

  const summary = () => summary_of(read())

  const provider = create_notify_provider({ read, perform })

  return Object.freeze({
    provider: () => provider,
    summary,
    mark_seen,
    ask,
    close_all,
    flush_asks,
    act: perform,
    answer,
    active,
    close,
    invoke,
    read,
    revision: revision_of,
  })
}
