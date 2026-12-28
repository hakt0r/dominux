import { create_provider } from '../tray/provider.js'; import { BELL, TITLE, menu_of } from './menu.js'
import { plain_text } from './model.js'
const clip = (v, max) => { const text = String(v ?? ''); return text.length <= max ? text : `${text.slice(0, max - 1)}…` }
const element_of = (state) => ({
  text: BELL, tone: state.list.some((record) => record.urgency === 2) ? 'bad' : state.unread > 0 ? 'warn' : 'text',
  title: state.count === 0 ? TITLE : `${state.count} active · ${state.unread} unread`, badge: state.count,
  pulse: state.count > 0 || state.unread > 0, level: null,})
const latest_of = (record) => record === null ? null : Object.freeze({
  id: record.id, app: record.app_name, summary: plain_text(record.summary),
  body: clip(plain_text(record.body), 160), tone: record.tone,}); export const summary_of = (state) =>
  Object.freeze({ count: state.count, unread: state.unread, seq: state.seq, latest: latest_of(state.latest) })
export const create_notify_provider = ({ read, perform }) => create_provider({
    id: 'notify', title: TITLE, icon: BELL, interval: 1000,
    element: () => element_of(read()), menu: () => menu_of(read()), act: (action, fields) => perform(action, fields),
  })
