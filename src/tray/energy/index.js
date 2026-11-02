import { create_provider, item, menu, section } from '../provider.js'
import {
  battery_tone,
  eta_text,
  governor_of,
  parse_power,
  profile_of,
  temperature_c,
} from './parse.js'
import {
  GOVERNOR_PATH,
  GOVERNORS_PATH,
  PROFILE_PATH,
  PROFILES_PATH,
  SYSTEM_PATHS,
  THERMAL_PATH,
  system_read,
  system_runner,
  system_write,
} from './sysfs.js'
import { start_inhibitor, probe_inhibitor, stop_inhibitor, write_choice } from './commands.js'

const ENERGY_INTERVAL = 10_000
const ICON = '󰁹'
const TITLE = 'Energy'
const FOOTER = 'sysfs'
const MENU_WIDTH = 340
const PERCENT_SCALE = 100
const UNKNOWN_PERCENT = '--'
const SEPARATOR = ' · '

const as_map = () => ({})

const empty_state = () => ({ battery: null, ac: null, governor: null, profile: null, temperature: null })

const state_of = (values = {}) => {
  const power = parse_power(values)
  return {
    battery: power.battery,
    ac: power.ac,
    governor: governor_of(values[GOVERNOR_PATH], values[GOVERNORS_PATH]),
    profile: profile_of(values[PROFILE_PATH], values[PROFILES_PATH]),
    temperature: temperature_c(values[THERMAL_PATH]),
  }
}

const read_state = (read) =>
  Promise.resolve()
    .then(() => read(SYSTEM_PATHS))
    .catch(as_map)
    .then(state_of)

const percent_text = (battery) => (battery.percent === null ? UNKNOWN_PERCENT : String(battery.percent))

const ac_text = (ac) => (ac === null ? 'No power supply' : ac.online ? 'AC online' : 'AC offline')

const summary_of = (state) => {
  const battery = state.battery
  if (battery === null) return ac_text(state.ac)
  return [`${percent_text(battery)}%`, battery.status, eta_text(battery)].filter((part) => part !== '').join(SEPARATOR)
}

const battery_element = (battery, state) => ({
  text: `${battery.charging ? '󰂄' : '󰁹'} ${percent_text(battery)}${battery.charging ? '+' : ''}`,
  tone: battery_tone(battery),
  title: summary_of(state),
})

const unknown_title = (state) =>
  state.battery === null && state.ac === null ? 'No power supply' : summary_of(state)

const element_of = (state) => {
  const battery = state.battery
  if (battery !== null && battery.percent !== null) return battery_element(battery, state)
  if (battery === null && state.ac !== null) return { text: '󰚥', tone: 'accent', title: summary_of(state) }
  return { text: '󰂃 --', tone: 'dim', title: unknown_title(state) }
}

const label_of = (name) => {
  const words = String(name).replace(/[-_]/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const charge_rows = (battery) => {
  if (battery === null) return [item({ kind: 'label', label: 'No battery detected', tone: 'dim' })]
  return [
    item({
      kind: 'meter',
      label: 'Charge',
      detail: battery.status,
      icon: battery.charging ? '󰂄' : '󰁹',
      trailing: `${percent_text(battery)}%`,
      value: (battery.percent ?? 0) / PERCENT_SCALE,
      tone: battery_tone(battery),
    }),
  ]
}

const inhibit_rows = (available, running) => {
  if (!available) return []
  return [
    item({
      kind: 'toggle',
      action: 'inhibit:toggle',
      label: 'Sleep inhibit',
      detail: running ? 'blocking sleep and idle' : 'allowing sleep',
      checked: running,
    }),
  ]
}

const choice_rows = (kind, choices, current) => {
  if (choices.length > 0) {
    return choices.map((name) =>
      item({ kind: 'radio', action: `${kind}:${name}`, label: label_of(name), checked: name === current }),
    )
  }
  return current === '' ? [] : [item({ kind: 'radio', label: label_of(current), checked: true, disabled: true })]
}

const power_rows = ({ state, available, running }) => [
  ...inhibit_rows(available, running),
  ...choice_rows('governor', state.governor?.available ?? [], state.governor?.current ?? ''),
  ...choice_rows('profile', state.profile?.choices ?? [], state.profile?.current ?? ''),
]

const energy_text = (battery) => {
  if (battery === null || battery.energy_wh === null) return ''
  if (battery.energy_full_wh === null) return `${battery.energy_wh.toFixed(1)} Wh`
  return `${battery.energy_wh.toFixed(1)} / ${battery.energy_full_wh.toFixed(1)} Wh`
}

const charge_detail = (battery) => {
  if (battery === null || battery.charge_mah === null || battery.energy_wh !== null) return null
  return item({ label: 'Charge', trailing: `${Math.round(battery.charge_mah)} mAh` })
}

const energy_detail = (battery) => {
  const text = energy_text(battery)
  return text === '' ? null : item({ label: 'Energy', trailing: text })
}

const draw_detail = (battery) => {
  if (battery === null || battery.power_w === null) return null
  return item({ label: 'Draw', trailing: `${battery.power_w.toFixed(1)} W` })
}

const cycles_detail = (battery) => {
  if (battery === null || battery.cycles === null) return null
  return item({ label: 'Charge cycles', trailing: String(battery.cycles) })
}

const temperature_detail = (temperature) =>
  temperature === null ? null : item({ label: 'Temperature', trailing: `${temperature.toFixed(1)} C` })

const ac_text_of = (ac) => (ac === null ? 'not present' : ac.online ? 'online' : 'offline')

const ac_detail = (ac) => item({ label: 'AC', trailing: ac_text_of(ac) })

const detail_rows = (state) => {
  const rows = [
    charge_detail(state.battery),
    energy_detail(state.battery),
    draw_detail(state.battery),
    cycles_detail(state.battery),
    temperature_detail(state.temperature),
    ac_detail(state.ac),
  ]
  return rows.filter((row) => row !== null)
}

const menu_of = ({ state, available, running, failure }) => {
  const sections = []
  if (failure !== '') sections.push(section('', [item({ kind: 'label', label: failure, tone: 'bad' })]))
  sections.push(section('', charge_rows(state.battery)))
  const power = power_rows({ state, available, running })
  if (power.length > 0) sections.push(section('Power', power))
  sections.push(section('Details', detail_rows(state)))
  return menu({ title: TITLE, subtitle: summary_of(state), icon: ICON, footer: FOOTER, width: MENU_WIDTH, sections })
}

export const create_energy = ({
  read = system_read,
  runner = system_runner,
  write = system_write,
  interval = ENERGY_INTERVAL,
} = {}) => {
  let state = empty_state()
  let available = false
  let probed = false
  let child = null
  let failure = ''

  const load = async () => {
    state = await read_state(read)
    if (!probed) {
      available = await probe_inhibitor(runner)
      probed = true
    }
  }

  const toggle_inhibitor = async () => {
    if (!available) return new Error('sleep inhibit unavailable')
    if (child === null) {
      const started = await start_inhibitor(runner)
      if (started instanceof Error) return started
      if (started === null || started === undefined) return new Error('systemd-inhibit failed to start')
      child = started
      return null
    }
    const stopped = await stop_inhibitor(child)
    child = null
    return stopped
  }

  const choose = async (path, name, choices) => {
    if (!choices.includes(name)) return new Error(`unknown choice: ${name}`)
    return write_choice(write, path, name)
  }

  const perform = async (kind, name) => {
    if (kind === 'inhibit' && name === 'toggle') return toggle_inhibitor()
    if (kind === 'governor') return choose(GOVERNOR_PATH, name, state.governor?.available ?? [])
    if (kind === 'profile') return choose(PROFILE_PATH, name, state.profile?.choices ?? [])
    return null
  }

  const act = async (action) => {
    const [kind, name] = String(action).split(':')
    const error = await perform(kind, name)
    failure = error instanceof Error ? error.message : ''
    await load()
  }

  return create_provider({
    id: 'energy',
    title: TITLE,
    icon: ICON,
    interval,
    update: load,
    element: () => element_of(state),
    menu: () => menu_of({ state, available, running: child !== null, failure }),
    act,
  })
}
