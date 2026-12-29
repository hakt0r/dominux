import { item, menu, section } from '../tray/provider.js'
import { CENTRE_WIDTH } from './kit.js'
import { plain_text } from './model.js'
import { clip } from './text.js'
export const BELL = '󰂚'
export const TITLE = 'Notifications'
export const MAX_CARDS = 5

const age_of = (created, at) => {
  const seconds = Math.max(0, Math.floor((Number(at) - Number(created)) / 1000))
  if (seconds < 60) return 'now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}
const app_of = (record) => record.app_name || 'System'
const label_of = (record) => {
  if (record.summary !== '') return record.summary
  const body = clip(plain_text(record.body), 120)
  return body === '' ? app_of(record) : body
}
const glyph_of = (record) => {
  const icon = record.app_icon.trim()
  const name = record.app_name.trim()
  return Array.from(icon).length === 1 ? icon : name === '' ? BELL : name.slice(0, 1).toUpperCase()
}
const action_item = (record, action) =>
  item({ action: `notify:action:${record.id}:${action.key}`, label: action.label || action.key, icon: '󰌷' })
const card_of = (record, at) => {
  const row = {
    action: `notify:open:${record.id}`,
    more: `notify:context:${record.id}`,
    icon: glyph_of(record),
    label: label_of(record),
    detail: `${app_of(record)} · ${age_of(record.created, at)}`,
    trailing: record.actions.length === 0 ? '' : record.actions[0].label,
    tone: record.tone,
  }
  const uri = String(record.icon?.data_uri ?? '')
  if (uri !== '') row.image = uri
  return item(row)
}
const record_of = (state, field) => state.list.find((entry) => entry.id === state[field]) ?? null
const context_section = (state) => {
  const record = record_of(state, 'context')
  if (record === null) return null
  return section(clip(label_of(record), 120), [
    item({ action: `notify:open:${record.id}`, label: 'Open', icon: '󰗽' }),
    ...record.actions.map((action) => action_item(record, action)),
    item({ action: `notify:dismiss:${record.id}`, label: 'Dismiss', icon: '󰆴', tone: 'dim' }),
  ])
}
const actions_section = (state) => {
  const record = record_of(state, 'selected')
  if (record === null) return null
  return section('Actions', [
    ...(record.body === ''
      ? []
      : [item({ kind: 'label', action: '', label: clip(plain_text(record.body), 240), tone: record.tone })]),
    ...record.actions.map((action) => action_item(record, action)),
    item({ action: `notify:dismiss:${record.id}`, label: 'Dismiss', icon: '󰆴', tone: 'dim' }),
  ])
}
const prompt_section = (record) => {
  const prompt = record.prompt
  return section(prompt.label, [
    item({
      kind: prompt.kind,
      action: '',
      name: prompt.name,
      label: prompt.label,
      detail: prompt.detail,
      value: '',
      tone: 'accent',
    }),
    item({ action: `notify:submit:${record.id}`, label: prompt.submit_label, icon: '󰗼', tone: 'accent' }),
    item({
      action: `notify:dismiss:${record.id}`,
      label: prompt.cancel_label,
      icon: '󰅖',
      tone: 'dim',
    }),
  ])
}
const sections_of = (state) =>
  [
    state.failure === '' ? null : section('', [item({ kind: 'label', action: '', label: state.failure, tone: 'bad' })]),
    section(
      '',
      state.list.slice(0, MAX_CARDS).length === 0
        ? [item({ kind: 'label', action: '', label: 'No notifications', detail: 'all caught up', tone: 'dim' })]
        : state.list.slice(0, MAX_CARDS).map((record) => card_of(record, state.at)),
    ),
    context_section(state),
    actions_section(state),
    ...state.list.filter((record) => record.prompt !== null).map(prompt_section),
    state.count === 0
      ? null
      : section('', [item({
        action: 'notify:dismiss-all',
        label: 'Dismiss all',
        detail: `${state.count} notification${state.count === 1 ? '' : 's'}`,
        icon: '󰆴',
        tone: 'dim',
      })]),
  ].filter((entry) => entry !== null)
export const menu_of = (state) =>
  menu({
    title: TITLE,
    subtitle: state.count === 0 ? 'all caught up' : `${state.count} active · ${state.unread} unread`,
    icon: BELL,
    width: CENTRE_WIDTH,
    sections: sections_of(state),
  })
