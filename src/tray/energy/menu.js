import { back_item, confirm_sections } from '../menu-parts.js'
import { item, menu, section } from '../provider.js'
import { amps_text, celsius_text, energy_text, label_of, percent_text, volts_text, watts_text } from './format.js'
import { unavailable_governors } from './governor.js'
import { INHIBIT } from './logind.js'
import { battery_tone, CHARGING_STATES, external_power, state_label, time_text } from './model.js'
const TITLE = 'Energy'
const ICON = '󰁹'
const WIDTH = 360
const PERCENT_SCALE = 100
const MAX_INHIBITORS = 3
const MAX_EXPANDED_ROWS = 5
const UNAVAILABLE_GOVERNORS = unavailable_governors()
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
const source_summary = (state) => {
  const external = external_power(null, state.on_battery)
  return external === true ? 'AC online' : external === false ? 'AC offline' : 'No power supply'
}
const summary_of = (state) =>
  state.battery === null
    ? source_summary(state)
    : joined([percent_text(state.battery.percent), state_label(state.battery.state), time_text(state.battery)])
export const element_of = (state) => {
  const battery = state.battery
  const title = summary_of(state)
  if (battery !== null && battery.percent !== null) {
    return {
      text: CHARGING_STATES.includes(battery.state) ? '󰂄' : '󰁹',
      tone: battery_tone(battery),
      title,
      level: battery.percent / PERCENT_SCALE,
    }
  }
  return battery === null && external_power(null, state.on_battery) === true
    ? { text: '󰚥', tone: 'accent', title, level: null }
    : { text: '󰂃', tone: 'dim', title, level: null }
}
const battery_item = (state) => {
  const battery = state.battery
  if (battery === null) {
    return item({
      kind: 'label',
      label: 'Battery',
      detail: state.sources.upower ? 'no battery detected' : 'UPower unavailable',
      tone: state.sources.upower ? 'dim' : 'bad',
    })
  }
  const detail = joined([
    state_label(battery.state),
    external_power(battery, state.on_battery) === true
      ? 'AC'
      : external_power(battery, state.on_battery) === false
      ? 'battery'
      : '',
    watts_text(battery.rate_w),
  ])
  return item({
    kind: 'meter',
    label: 'Battery',
    detail,
    icon: CHARGING_STATES.includes(battery.state) ? '󰂄' : '󰁹',
    trailing: percent_text(battery.percent),
    value: (battery.percent ?? 0) / PERCENT_SCALE,
    tone: battery_tone(battery),
  })
}
const health_item = (battery) => {
  const text = joined([
    percent_text(battery.health ?? battery.capacity),
    battery.wear === null ? '' : `${percent_text(battery.wear)} wear`,
    battery.cycles === null ? '' : `${battery.cycles} cycles`,
  ])
  return item({ kind: 'label', label: 'Health', detail: text || 'unknown' })
}
const readonly_detail = (profiles) =>
  profiles.readonly
    ? profiles.source === 'sysfs' ? 'read-only (root required)' : 'read-only (no PowerProfiles daemon)'
    : ''
const profile_row = (profiles, profile) =>
  item({
    kind: 'radio',
    action: profiles.readonly ? '' : `profile:${profile.id}`,
    label: profile.label,
    checked: profile.id === profiles.active,
    disabled: profiles.readonly,
    detail: readonly_detail(profiles),
    trailing: profile.id === profiles.active ? 'active' : '',
  })
const profile_rows = (profiles) => {
  if (!profiles.available) {
    return [item({
      kind: 'label',
      label: 'Power profiles unavailable',
      detail: 'no daemon or ACPI platform profile',
      tone: 'dim',
    })]
  }
  if (profiles.profiles.length === 0) {
    return profiles.active === ''
      ? [item({ kind: 'label', label: 'No power profiles', tone: 'dim' })]
      : [item({
        kind: 'radio',
        label: label_of(profiles.active),
        checked: true,
        trailing: 'active',
        disabled: true,
      })]
  }
  return profiles.profiles.map((profile) => profile_row(profiles, profile))
}
const governor_row = (governors, governor) =>
  item({
    kind: 'radio',
    action: governors.readonly ? '' : `governor:${governor.id}`,
    label: governor.label,
    checked: governor.id === governors.active,
    disabled: governors.readonly,
    detail: governors.readonly ? 'read-only (root required)' : '',
    trailing: governor.id === governors.active ? 'active' : '',
  })
const governor_section = (state) => {
  const governors = state.governors ?? UNAVAILABLE_GOVERNORS
  if (!governors.available || governors.governors.length === 0) return null
  const mixed = governors.active === '' && governors.policies.length > 1
    ? [item({ kind: 'label', label: 'Mixed governors', detail: 'policies differ', tone: 'warn' })]
    : []
  return section('CPU governor', [
    ...mixed,
    ...governors.governors.map((governor) => governor_row(governors, governor)),
  ])
}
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
const power_row = (logind, action, label, icon) => {
  const raw = logind.can[action] ?? 'na'
  return item({
    action: `power:${action}`,
    label,
    icon,
    detail: raw === 'yes' ? '' : `unavailable (${raw})`,
    disabled: raw !== 'yes',
  })
}
const power_expansion = (
  logind,
) => [...POWER_ROWS.map(([action, label, icon]) => power_row(logind, action, label, icon)), back_item()]
const power_trigger = () => item({ action: POWER_ACTION, more: POWER_ACTION, label: 'Sleep & power', icon: '󰒲' })
const details_trigger = () =>
  item({ action: DETAILS_ACTION, more: DETAILS_ACTION, label: 'Battery details', icon: '󰋽' })
const metric = (label, text) => (text === '' ? null : item({ kind: 'label', label, trailing: text }))
const detail_metrics = (battery) => {
  if (battery === null) return []
  const design = energy_text(battery.energy_full_design)
  const full = energy_text(battery.energy_full)
  return [
    metric('Design / full', design === '' && full === '' ? '' : `${design || '--'} / ${full || '--'}`),
    metric('Voltage', volts_text(battery.voltage)),
    metric('Current', amps_text(battery.current)),
    metric('Temperature', celsius_text(battery.temperature)),
  ].filter((row) => row !== null)
}
const details_expansion = (state) => {
  const inhibitors = state.inhibitors.slice(0, MAX_INHIBITORS).map((inhibitor) =>
    item({
      kind: 'label',
      label: inhibitor.who || inhibitor.what,
      detail: inhibitor.why || inhibitor.what,
      tone: 'warn',
    })
  )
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
const confirm_prompt = (state) =>
  confirm_sections({
    verb: DIALOG_VERBS[state.pending] ?? state.pending,
    detail: 'This ends the current session.',
    confirm_action: `power:confirm:${state.pending}`,
    cancel_action: BACK,
  })
const sections_of = (state) => {
  if (state.pending !== '') return confirm_prompt(state)
  const governors = governor_section(state)
  return [
    ...(state.failure === '' ? [] : [section('', [item({ kind: 'label', label: state.failure, tone: 'bad' })])]),
    section('', [battery_item(state), ...(state.battery === null ? [] : [health_item(state.battery)])]),
    section('Power profile', profile_rows(state.profiles)),
    ...(governors === null ? [] : [governors]),
    ...tail_sections(state),
  ]
}
export const menu_of = (state) =>
  menu({
    title: TITLE,
    subtitle: summary_of(state),
    icon: ICON,
    width: WIDTH,
    sections: sections_of(state),
  })
