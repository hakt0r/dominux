// provider — the notification server's tray face. It reads one state snapshot
// and turns it into the bell element, the centre menu and the summary the bar
// uses for its marquee. It owns no popup and no bus.

import { create_provider } from '../tray/provider.js'
import { BELL, TITLE, menu_of } from './menu.js'
import { plain_text } from './model.js'

const INTERVAL = 1000
const URGENT = 2
const LATEST_BODY = 160

const clip = (value, max) => {
  const text = String(value ?? '')
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

const urgent = (record) => record.urgency === URGENT

const element_tone = (state) => {
  if (state.list.some(urgent)) return 'bad'
  return state.unread > 0 ? 'warn' : 'text'
}

const element_title = (state) => {
  if (state.count === 0) return TITLE
  return `${state.count} active · ${state.unread} unread`
}

const element_of = (state) => ({
  text: BELL,
  tone: element_tone(state),
  title: element_title(state),
  badge: state.count,
  pulse: state.count > 0 || state.unread > 0,
  level: null,
})

const latest_of = (record) =>
  record === null
    ? null
    : Object.freeze({
      id: record.id,
      app: record.app_name,
      summary: plain_text(record.summary),
      body: clip(plain_text(record.body), LATEST_BODY),
      tone: record.tone,
    })

export const summary_of = (state) =>
  Object.freeze({
    count: state.count,
    unread: state.unread,
    seq: state.seq,
    latest: latest_of(state.latest),
  })

export const create_notify_provider = ({ read, perform }) =>
  create_provider({
    id: 'notify',
    title: TITLE,
    icon: BELL,
    interval: INTERVAL,
    element: () => element_of(read()),
    menu: () => menu_of(read()),
    act: (action, fields) => perform(action, fields),
  })
