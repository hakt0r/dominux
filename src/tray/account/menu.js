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
const LABELS = Object.freeze({ suspend: 'Suspend', reboot: 'Reboot…', poweroff: 'Power off…' })
const ICONS = Object.freeze({
  lock: '󰌾',
  logout: '󰍃',
  suspend: '󰒲',
  reboot: '󰜉',
  poweroff: '󰐥',
})
const DETAILS = Object.freeze({
  suspend: 'The machine will sleep.',
  reboot: 'This ends the current session.',
  poweroff: 'This ends the current session.',
})

const user_name = (state) => state.identity.user || 'user'
const host_name = (state) => state.identity.host || 'localhost'

const session_text = (session) => {
  if (session === null) return 'no session'
  return session.tty || session.display || session.id || 'session'
}

export const element_of = (state) => ({
  text: ICON,
  tone: 'text',
  title: `${user_name(state)}@${host_name(state)} · ${session_text(state.session)}`,
  level: null,
})

const power_row = (state, action) => {
  const raw = state.logind.can?.[action] ?? 'na'
  return item({
    action: `account:${action}`,
    label: LABELS[action],
    icon: ICONS[action],
    detail: raw === 'yes' ? '' : `unavailable (${raw})`,
    disabled: raw !== 'yes',
  })
}

const lock_row = (state) =>
  state.lock && state.session !== null ? item({ action: LOCK, label: 'Lock', icon: ICONS.lock }) : null

const logout_row = (state) =>
  item({
    action: LOGOUT,
    label: 'Log out',
    icon: ICONS.logout,
    detail: state.session === null ? 'no session' : '',
    disabled: state.session === null,
  })

const action_rows = (state) =>
  [lock_row(state), logout_row(state), ...POWER_ACTIONS.map((action) => power_row(state, action))]
    .filter((row) => row !== null)

const failure_section = (message) => section('', [item({ kind: 'label', label: message, tone: 'bad' })])

const action_sections = (state) => [
  ...(state.failure === '' ? [] : [failure_section(state.failure)]),
  section('', action_rows(state)),
]

const unavailable_sections = (state) => [
  section('', [
    item({ kind: 'label', label: 'logind unavailable', detail: state.logind.error || state.error, tone: 'bad' }),
  ]),
]

const confirm_sections = (state) => {
  const verb = VERBS[state.pending] ?? state.pending
  return [
    section('', [
      item({ kind: 'label', label: `${verb} now?`, detail: DETAILS[state.pending] ?? '', tone: 'warn' }),
    ]),
    section('', [
      item({ action: `${CONFIRM_PREFIX}${state.pending}`, label: verb, icon: '󰗼', tone: 'warn' }),
      item({ action: BACK, label: 'Cancel', icon: '󰅖' }),
    ]),
  ]
}

const sections_of = (state) => {
  if (state.pending !== '') return confirm_sections(state)
  if (!state.logind.available) return unavailable_sections(state)
  return action_sections(state)
}

export const menu_of = (state) =>
  menu({
    title: state.identity.user || TITLE,
    subtitle: state.identity.host,
    icon: ICON,
    width: WIDTH,
    sections: sections_of(state),
  })
