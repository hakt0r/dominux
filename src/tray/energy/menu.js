import { item, menu, section } from '../provider.js'
import { amps_text, celsius_text, energy_text, label_of, percent_text, volts_text, watts_text } from './format.js'
import { INHIBIT } from './logind.js'
import { CHARGING_STATES, battery_tone, external_power, state_label, time_text } from './model.js'

const TITLE = 'Energy'
const ICON = '󰁹'
const WIDTH = 360
const PERCENT_SCALE = 100
const MAX_INHIBITORS = 3
const MAX_EXPANDED_ROWS = 5

export const POWER_ACTION = 'energy:power'
export const DETAILS_ACTION = 'energy:details'
export const BACK = 'nav:back'

const DIALOG_VERBS = Object.freeze({
  suspend: 'Suspend',
  hibernate: 'Hibernate',
  reboot: 'Reboot',
  poweroff: 'Power off',
})

const POWER_ROWS = Object.freeze([
  ['suspend', 'Suspend', '󰒲'],
  ['hibernate', 'Hibernate', '󰤄'],
  ['reboot', 'Reboot', '󰜉'],
  ['poweroff', 'Power off', '󰐥'],
])

const joined = (parts) => parts.filter((part) => part !== '').join(' · ')

const source_word = (state) => {
  const external = external_power(state.battery, state.on_battery)
  if (external === true) return 'AC'
  if (external === false) return 'battery'
  return ''
}

const source_summary = (state) => {
  const external = external_power(null, state.on_battery)
  if (external === true) return 'AC online'
  if (external === false) return 'AC offline'
  return 'No power supply'
}

const summary_of = (state) => {
  const battery = state.battery
  if (battery === null) return source_summary(state)
  return joined([percent_text(battery.percent), state_label(battery.state), time_text(battery)])
}

const footer_of = (state) => {
  const parts = []
  if (state.sources.upower) parts.push('upower')
  if (state.sources.logind) parts.push('logind')
  return parts.length === 0 ? 'sysfs' : parts.join(' · ')
}

export const element_of = (state) => {
  const battery = state.battery
  const title = summary_of(state)
  if (battery !== null && battery.percent !== null) {
    const charging = CHARGING_STATES.includes(battery.state)
    const glyph = charging ? '󰂄' : '󰁹'
    const plus = charging ? '+' : ''
    return { text: `${glyph} ${Math.round(battery.percent)}${plus}`, tone: battery_tone(battery), title }
  }
  if (battery === null && external_power(null, state.on_battery) === true) {
    return { text: '󰚥', tone: 'accent', title }
  }
  return { text: '󰂃 --', tone: 'dim', title }
}

const battery_detail = (state) =>
  joined([state_label(state.battery.state), source_word(state), watts_text(state.battery.rate_w)])

const missing_battery = (state) =>
  item({
    kind: 'label',
    label: 'Battery',
    detail: state.sources.upower ? 'no battery detected' : 'UPower unavailable',
    tone: state.sources.upower ? 'dim' : 'bad',
  })

const battery_item = (state) => {
  const battery = state.battery
  if (battery === null) return missing_battery(state)
  return item({
    kind: 'meter',
    label: 'Battery',
    detail: battery_detail(state),
    icon: CHARGING_STATES.includes(battery.state) ? '󰂄' : '󰁹',
    trailing: percent_text(battery.percent),
    value: (battery.percent ?? 0) / PERCENT_SCALE,
    tone: battery_tone(battery),
  })
}

const health_text = (battery) =>
  joined([
    percent_text(battery.health ?? battery.capacity),
    battery.wear === null ? '' : `${percent_text(battery.wear)} wear`,
    battery.cycles === null ? '' : `${battery.cycles} cycles`,
  ])

const health_item = (battery) =>
  item({ kind: 'label', label: 'Health', detail: health_text(battery) || 'unknown' })

const profile_row = (profiles, profile) =>
  item({
    kind: 'radio',
    action: profiles.readonly ? '' : `profile:${profile.id}`,
    label: profile.label,
    checked: profile.id === profiles.active,
    disabled: profiles.readonly,
    detail: profiles.readonly ? 'read-only (no PowerProfiles daemon)' : '',
  })

const profile_rows = (profiles) => {
  if (!profiles.available) return [item({ kind: 'label', label: 'Power profiles unavailable', tone: 'dim' })]
  if (profiles.profiles.length === 0) {
    if (profiles.active === '') return [item({ kind: 'label', label: 'No power profiles', tone: 'dim' })]
    return [item({ kind: 'radio', label: label_of(profiles.active), checked: true, disabled: true })]
  }
  return profiles.profiles.map((profile) => profile_row(profiles, profile))
}

const power_section = (profiles) => section('Power', profile_rows(profiles))

const inhibit_item = (state) => {
  const running = state.inhibit_fd !== null
  return item({
    kind: 'toggle',
    action: running ? 'sleep:inhibit:off' : 'sleep:inhibit:on',
    label: 'Sleep inhibit',
    detail: running ? `${INHIBIT.who} · ${INHIBIT.why}` : '',
    icon: running ? '󰅶' : '󰈈',
    checked: running,
    disabled: !state.logind.available,
  })
}

const back_item = () => item({ action: BACK, label: 'Back', icon: '󰁍', tone: 'dim' })

const power_row = (logind, action, label, icon) => {
  const raw = logind.can[action] ?? 'na'
  const available = raw === 'yes'
  return item({
    action: `power:${action}`,
    label,
    icon,
    detail: available ? '' : `unavailable (${raw})`,
    disabled: !available,
  })
}

const power_expansion = (logind) =>
  [...POWER_ROWS.map(([action, label, icon]) => power_row(logind, action, label, icon)), back_item()]

const power_trigger = () =>
  item({ action: POWER_ACTION, more: POWER_ACTION, label: 'Sleep & power', icon: '󰒲' })

const details_trigger = () =>
  item({ action: DETAILS_ACTION, more: DETAILS_ACTION, label: 'Battery details', icon: '󰋽' })

const metric = (label, text) => (text === '' ? null : item({ kind: 'label', label, trailing: text }))

const capacity_text = (battery) => {
  const design = energy_text(battery.energy_full_design)
  const full = energy_text(battery.energy_full)
  return design === '' && full === '' ? '' : `${design || '--'} / ${full || '--'}`
}

const detail_metrics = (battery) => {
  if (battery === null) return []
  return [
    metric('Design / full', capacity_text(battery)),
    metric('Voltage', volts_text(battery.voltage)),
    metric('Current', amps_text(battery.current)),
    metric('Temperature', celsius_text(battery.temperature)),
  ].filter((row) => row !== null)
}

const inhibitor_item = (inhibitor) =>
  item({ kind: 'label', label: inhibitor.who || inhibitor.what, detail: inhibitor.why || inhibitor.what, tone: 'warn' })

const inhibitor_rows = (inhibitors) => inhibitors.slice(0, MAX_INHIBITORS).map(inhibitor_item)

const details_expansion = (state) => {
  const inhibitors = inhibitor_rows(state.inhibitors)
  const room = Math.max(0, MAX_EXPANDED_ROWS - inhibitors.length - 1)
  return [...detail_metrics(state.battery).slice(0, room), ...inhibitors, back_item()]
}

const tail_sections = (state) => {
  if (state.expanded === 'power') {
    return [
      section('', [inhibit_item(state), power_trigger()]),
      section('', power_expansion(state.logind)),
      section('', [details_trigger()]),
    ]
  }
  if (state.expanded === 'details') {
    return [
      section('', [inhibit_item(state), power_trigger(), details_trigger()]),
      section('', details_expansion(state)),
    ]
  }
  return [section('', [inhibit_item(state), power_trigger(), details_trigger()])]
}

const error_section = (message) => section('', [item({ kind: 'label', label: message, tone: 'bad' })])

const confirm_sections = (state) => {
  const verb = DIALOG_VERBS[state.pending] ?? state.pending
  return [
    section('', [
      item({ kind: 'label', label: `${verb} now?`, detail: 'This ends the current session.', tone: 'warn' }),
    ]),
    section('', [
      item({ action: `power:confirm:${state.pending}`, label: verb, icon: '󰗼', tone: 'warn' }),
      item({ action: BACK, label: 'Cancel', icon: '󰅖' }),
    ]),
  ]
}

const sections_of = (state) => {
  if (state.pending !== '') return confirm_sections(state)
  const health = state.battery === null ? [] : [health_item(state.battery)]
  return [
    ...(state.failure === '' ? [] : [error_section(state.failure)]),
    section('', [battery_item(state), ...health]),
    power_section(state.profiles),
    ...tail_sections(state),
  ]
}

export const menu_of = (state) =>
  menu({
    title: TITLE,
    subtitle: summary_of(state),
    icon: ICON,
    footer: footer_of(state),
    width: WIDTH,
    sections: sections_of(state),
  })
