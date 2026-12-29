import { confirm_sections } from '../menu-parts.js'
import { item, menu, section } from '../provider.js'
export const ICON = '󰀄'
export const LOCK = 'account:lock'
export const LOGOUT = 'account:logout'
export const BACK = 'nav:back'
export const CONFIRM_PREFIX = 'account:confirm:'
export const POWER_ACTIONS = Object.freeze(['suspend', 'reboot', 'poweroff'])
const TITLE = 'Account'
const WIDTH = 300
const VERBS = Object.freeze({ suspend: 'Suspend', reboot: 'Reboot', poweroff: 'Power off' })
const LABELS = Object.freeze({ suspend: 'Suspend…', reboot: 'Reboot…', poweroff: 'Power off…' })
const ICONS = Object.freeze({ lock: '󰌾', logout: '󰍃', suspend: '󰒲', reboot: '󰜉', poweroff: '󰐥' })
const DETAILS = Object.freeze({
  suspend: 'The machine will sleep.',
  reboot: 'This ends the current session.',
  poweroff: 'This ends the current session.',
})
const user_name = (state) => state.identity.user || 'user'
const host_name = (state) => state.identity.host || 'localhost'
const session_text = (session) =>
  session === null ? 'no session' : session.tty || session.display || session.id || 'session'
export const element_of = (state) => ({
  text: ICON,
  tone: 'text',
  title: `${user_name(state)}@${host_name(state)} · ${session_text(state.session)}`,
  level: null,
})
const session_rows = (state) => {
  const rows = []
  if (state.lock && state.session !== null) rows.push(item({ action: LOCK, label: 'Lock', icon: ICONS.lock }))
  rows.push(
    item({
      action: LOGOUT,
      label: 'Log out',
      icon: ICONS.logout,
      detail: state.session === null ? 'no session' : '',
      disabled: state.session === null,
    }),
  )
  return rows
}
const power_rows = (state) =>
  POWER_ACTIONS.map((action) => {
    const raw = state.logind.can?.[action] ?? 'na'
    return item({
      action: `account:${action}`,
      label: LABELS[action],
      icon: ICONS[action],
      detail: raw === 'yes' ? '' : `unavailable (${raw})`,
      disabled: raw !== 'yes',
    })
  })
const confirm_prompt = (state) =>
  confirm_sections({
    verb: VERBS[state.pending] ?? state.pending,
    detail: DETAILS[state.pending] ?? '',
    confirm_action: `${CONFIRM_PREFIX}${state.pending}`,
    cancel_action: BACK,
  })
const sections_of = (state) => {
  if (state.pending !== '') return confirm_prompt(state)
  if (!state.logind.available) {
    return [
      section('', [
        item({ kind: 'label', label: 'logind unavailable', detail: state.logind.error || state.error, tone: 'bad' }),
      ]),
    ]
  }
  return [
    ...(state.failure === '' ? [] : [section('', [item({ kind: 'label', label: state.failure, tone: 'bad' })])]),
    section('Session', session_rows(state)),
    section('Power', power_rows(state)),
  ]
}
export const menu_of = (state) =>
  menu({
    title: state.identity.user || TITLE,
    subtitle: state.identity.host,
    icon: ICON,
    width: WIDTH,
    sections: sections_of(state),
  })
