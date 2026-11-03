import { item, menu, section } from '../provider.js'
import { amps_text, celsius_text, energy_text, label_of, percent_text, volts_text, watts_text } from './format.js'
import {
  CHARGING_STATES,
  battery_tone,
  external_power,
  is_battery,
  state_label,
  state_name,
  time_text,
} from './model.js'

const TITLE = 'Energy'
const ICON = '󰁹'
const WIDTH = 360
const PERCENT_SCALE = 100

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
  ['poweroff', 'Power Off', '󰐥'],
])

const POLICY_ROWS = Object.freeze([
  ['lid', 'Lid switch'],
  ['lid_external', 'Lid switch (AC)'],
  ['power_key', 'Power key'],
])

const source_summary = (state) => {
  const external = external_power(null, state.on_battery)
  if (external === true) return 'AC online'
  if (external === false) return 'AC offline'
  return 'No power supply'
}

const summary_of = (state) => {
  const battery = state.battery
  if (battery === null) return source_summary(state)
  return [percent_text(battery.percent), state_label(battery.state), time_text(battery)]
    .filter((part) => part !== '')
    .join(' · ')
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

const meter_of = (battery) =>
  item({
    kind: 'meter',
    label: 'Charge',
    detail: state_label(battery.state),
    icon: CHARGING_STATES.includes(battery.state) ? '󰂄' : '󰁹',
    trailing: percent_text(battery.percent),
    value: (battery.percent ?? 0) / PERCENT_SCALE,
    tone: battery_tone(battery),
  })

const rate_row = (battery) => {
  const text = watts_text(battery.rate_w)
  return text === '' ? null : item({ label: 'Rate', trailing: text, detail: state_label(battery.state) })
}

const time_row = (battery) => {
  const text = time_text(battery)
  return text === '' ? null : item({ label: 'Time', trailing: text })
}

const source_row = (state) => {
  const external = external_power(state.battery, state.on_battery)
  return external === null ? null : item({ label: 'Power source', trailing: external ? 'AC' : 'Battery' })
}

const charge_section = (state) => {
  const battery = state.battery
  if (battery === null) {
    const label = state.sources.upower ? 'No battery detected' : 'UPower unavailable'
    return section('Charge', [item({ kind: 'label', label, tone: state.sources.upower ? 'dim' : 'bad' })])
  }
  const rows = [meter_of(battery), rate_row(battery), time_row(battery), source_row(state)]
  return section('Charge', rows.filter((row) => row !== null))
}

const metric = (label, text) => (text === '' ? null : item({ label, trailing: text }))

const threshold_row = (battery) =>
  battery.threshold === null
    ? null
    : item({ label: 'Charge limit', trailing: percent_text(battery.threshold), detail: 'read-only' })

const details_row = () => item({ action: 'battery:details', label: 'Battery details', icon: '󰋽' })

const health_rows = (battery) =>
  [
    metric('Capacity', percent_text(battery.capacity)),
    metric('Health', percent_text(battery.health)),
    metric('Wear', percent_text(battery.wear)),
    metric('Cycles', battery.cycles === null ? '' : String(battery.cycles)),
    metric('Design', energy_text(battery.energy_full_design)),
    metric('Full', energy_text(battery.energy_full)),
    metric('Voltage', volts_text(battery.voltage)),
    metric('Current', amps_text(battery.current)),
    metric('Temperature', celsius_text(battery.temperature)),
    threshold_row(battery),
    details_row(),
  ].filter((row) => row !== null)

const health_section = (state) => (state.battery === null ? null : section('Health', health_rows(state.battery)))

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

const inhibit_row = (state) => {
  const running = state.inhibit_fd !== null
  return item({
    kind: 'toggle',
    action: running ? 'sleep:inhibit:off' : 'sleep:inhibit:on',
    label: 'Sleep inhibit',
    detail: running ? 'sleep · dominux power panel' : 'allowing sleep',
    icon: running ? '󰅶' : '󰈈',
    checked: running,
    disabled: !state.logind.available,
  })
}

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

const power_rows = (logind) => POWER_ROWS.map(([action, label, icon]) => power_row(logind, action, label, icon))

const policy_row = (policy, key, label) =>
  policy[key] ? item({ kind: 'label', label, trailing: policy[key] }) : null

const policy_rows = (policy) =>
  POLICY_ROWS.map(([key, label]) => policy_row(policy, key, label)).filter((row) => row !== null)

const sleep_section = (state) =>
  section('Sleep', [inhibit_row(state), ...power_rows(state.logind), ...policy_rows(state.logind.policy)])

const inhibitor_row = (inhibitor) =>
  item({
    label: inhibitor.who || inhibitor.what,
    detail: [inhibitor.what, inhibitor.why, inhibitor.mode].filter((part) => part !== '').join(' · '),
    trailing: inhibitor.pid === 0 ? '' : `pid ${inhibitor.pid}`,
  })

const inhibitors_section = (inhibitors) =>
  inhibitors.length === 0 ? null : section('Inhibitors', inhibitors.map(inhibitor_row))

const device_row = (device) =>
  item({
    kind: 'label',
    label: device.model || device.path,
    detail: state_label(state_name(device.state)),
    trailing: percent_text(device.percentage),
  })

const details_section = (state) => {
  const battery = state.battery
  const summary = battery === null
    ? []
    : [
        metric('Model', battery.model),
        metric('Native path', battery.native_path),
        metric('Rechargeable', battery.rechargeable ? 'yes' : 'no'),
        metric('Warning level', String(battery.warning_level)),
        metric('Batteries', String(battery.count)),
      ]
  const devices = state.devices.filter(is_battery).map(device_row)
  const rows = [...summary, ...devices, item({ action: 'nav:back', label: 'Back', icon: '󰅖' })]
  return section('Battery details', rows.filter((row) => row !== null))
}

const error_section = (message) => section('', [item({ kind: 'label', label: message, tone: 'bad' })])

const confirm_label = (verb) =>
  item({ kind: 'label', label: `${verb} now?`, detail: 'This ends the current session.', tone: 'warn' })

const confirm_sections = (state) => {
  const verb = DIALOG_VERBS[state.pending] ?? state.pending
  return [
    section('', [confirm_label(verb)]),
    section('', [
      item({ action: `power:confirm:${state.pending}`, label: verb, icon: '󰗼', tone: 'warn' }),
      item({ action: 'nav:back', label: 'Cancel', icon: '󰅖' }),
    ]),
  ]
}

const sections_of = (state) => {
  if (state.view === 'confirm' && state.pending !== '') return confirm_sections(state)
  const rows = []
  if (state.failure !== '') rows.push(error_section(state.failure))
  rows.push(charge_section(state))
  const health = health_section(state)
  if (health !== null) rows.push(health)
  rows.push(power_section(state.profiles))
  rows.push(sleep_section(state))
  const inhibitors = inhibitors_section(state.inhibitors)
  if (inhibitors !== null) rows.push(inhibitors)
  if (state.view === 'details') rows.push(details_section(state))
  return rows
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
