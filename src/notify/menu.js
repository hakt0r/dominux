// menu — the notification centre as a tray menu model. Compact cards first,
// then the context/actions expansions, prompt forms and dismiss-all. Pure: the
// provider owns the state, this file only shapes it.

import { item, menu, section } from '../tray/provider.js'
import { CENTRE_WIDTH } from './kit.js'
import { plain_text } from './model.js'

export const BELL = '󰂚'
export const TITLE = 'Notifications'
export const MAX_CARDS = 5

const MAX_BODY_TEXT = 240
const MAX_DETAIL = 120
const SECONDS = 60
const MINUTES = 60
const HOURS = 24

const OPEN_ICON = '󰗽'
const DISMISS_ICON = '󰆴'
const SUBMIT_ICON = '󰗼'
const ACTION_ICON = '󰌷'

const clip = (value, max) => {
  const text = String(value ?? '')
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

const age_of = (created, at) => {
  const seconds = Math.max(0, Math.floor((Number(at) - Number(created)) / 1000))
  if (seconds < SECONDS) return 'now'
  const minutes = Math.floor(seconds / SECONDS)
  if (minutes < MINUTES) return `${minutes}m`
  const hours = Math.floor(minutes / MINUTES)
  return hours < HOURS ? `${hours}h` : `${Math.floor(hours / HOURS)}d`
}

const app_of = (record) => record.app_name || 'System'

const label_of = (record) => {
  if (record.summary !== '') return record.summary
  const body = clip(plain_text(record.body), MAX_DETAIL)
  return body === '' ? app_of(record) : body
}

const monogram = (record) => {
  const name = record.app_name.trim()
  return name === '' ? BELL : name.slice(0, 1).toUpperCase()
}

const glyph_of = (record) => {
  const icon = record.app_icon.trim()
  return Array.from(icon).length === 1 ? icon : monogram(record)
}

const primary_of = (record) => (record.actions.length === 0 ? '' : record.actions[0].label)

const card_of = (record, at) => {
  const row = {
    action: `notify:open:${record.id}`,
    more: `notify:context:${record.id}`,
    icon: glyph_of(record),
    label: label_of(record),
    detail: `${app_of(record)} · ${age_of(record.created, at)}`,
    trailing: primary_of(record),
    tone: record.tone,
  }
  const uri = String(record.icon?.data_uri ?? '')
  if (uri !== '') row.image = uri
  return item(row)
}

const empty_row = () =>
  item({ kind: 'label', action: '', label: 'No notifications', detail: 'all caught up', tone: 'dim' })

const cards_section = (state) => {
  const cards = state.list.slice(0, MAX_CARDS)
  return section('', cards.length === 0 ? [empty_row()] : cards.map((record) => card_of(record, state.at)))
}

const action_item = (record, action) =>
  item({ action: `notify:action:${record.id}:${action.key}`, label: action.label || action.key, icon: ACTION_ICON })

const context_section = (state) => {
  const record = state.list.find((entry) => entry.id === state.context) ?? null
  if (record === null) return null
  return section(clip(label_of(record), MAX_DETAIL), [
    item({ action: `notify:open:${record.id}`, label: 'Open', icon: OPEN_ICON }),
    item({ action: `notify:dismiss:${record.id}`, label: 'Dismiss', icon: DISMISS_ICON, tone: 'dim' }),
    ...record.actions.map((action) => action_item(record, action)),
  ])
}

const body_row = (record) => {
  const body = clip(plain_text(record.body), MAX_BODY_TEXT)
  return item({ kind: 'label', action: '', label: body, tone: record.tone })
}

const actions_section = (state) => {
  const record = state.list.find((entry) => entry.id === state.selected) ?? null
  if (record === null) return null
  return section('Actions', [
    ...(record.body === '' ? [] : [body_row(record)]),
    ...record.actions.map((action) => action_item(record, action)),
    item({ action: `notify:dismiss:${record.id}`, label: 'Dismiss', icon: DISMISS_ICON, tone: 'dim' }),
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
    item({ action: `notify:submit:${record.id}`, label: prompt.submit_label, icon: SUBMIT_ICON, tone: 'accent' }),
  ])
}

const prompt_sections = (state) =>
  state.list.filter((record) => record.prompt !== null).map(prompt_section)

const dismiss_section = (state) =>
  state.count === 0
    ? null
    : section('', [item({ action: 'notify:dismiss-all', label: 'Dismiss all', icon: DISMISS_ICON, tone: 'dim' })])

const failure_section = (state) =>
  state.failure === '' ? null : section('', [item({ kind: 'label', action: '', label: state.failure, tone: 'bad' })])

const sections_of = (state) =>
  [
    failure_section(state),
    cards_section(state),
    context_section(state),
    actions_section(state),
    ...prompt_sections(state),
    dismiss_section(state),
  ].filter((entry) => entry !== null)

const subtitle_of = (state) =>
  state.count === 0 ? 'all caught up' : `${state.count} active · ${state.unread} unread`

export const menu_of = (state) =>
  menu({
    title: TITLE,
    subtitle: subtitle_of(state),
    icon: BELL,
    width: CENTRE_WIDTH,
    sections: sections_of(state),
  })
