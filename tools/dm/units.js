import { exec_line } from 'rt:service'
export const DM_UNIT = 'dominux-dm.service'
export const DM_ALIAS = 'display-manager.service'
export const UNIT_PATH = '/etc/systemd/system/dominux-dm.service'
export const ALIAS_PATH = '/etc/systemd/system/display-manager.service'
export const KNOWN_DMS = Object.freeze([
  'gdm.service',
  'gdm3.service',
  'sddm.service',
  'plasmalogin.service',
  'lightdm.service',
  'lxdm.service',
  'slim.service',
  'xdm.service',
  'nodm.service',
  'ly.service',
  'greetd.service',
  'cosmic-greeter.service',
])
const UNIT_PATTERN = /^[A-Za-z0-9@_.-]+\.service$/
export const render_dm_unit = (root, { tty = 'tty1' } = {}) =>
  `[Unit]
Description=dominux display manager
After=systemd-user-sessions.service
Conflicts=getty@${tty}.service

[Service]
Type=simple
ExecStart=${exec_line([`${root}/bin/dominux`, 'dm', 'greeter'])}
TTYPath=/dev/${tty}
TTYReset=yes
TTYVHangup=yes
StandardInput=tty
StandardOutput=tty
StandardError=tty
Restart=on-failure
RestartSec=2

[Install]
WantedBy=graphical.target
Alias=display-manager.service
`
const state_fields = (
  { previous, previousPath, previousEnabled, defaultTarget, installedAt, graphical },
) => ({ previous, previousPath, previousEnabled, defaultTarget, installedAt, graphical })
export const render_state = (
  {
    previous = null,
    previousPath = null,
    previousEnabled = false,
    defaultTarget = 'graphical.target',
    installedAt = null,
    graphical = null,
  } = {},
) =>
  JSON.stringify(
    state_fields({ previous, previousPath, previousEnabled, defaultTarget, installedAt, graphical }),
    null,
    2,
  ) +
  '\n'
const previous_of = (value) => (value === DM_UNIT || value === DM_ALIAS ? null : value ?? null)
const graphical_of = (value) => (value === true ? true : value === false ? false : null)
export const normalize_state = (state = {}) => {
  const previous = previous_of(state.previous)
  return {
    previous,
    previousPath: previous === null ? null : state.previousPath || null,
    previousEnabled: previous === null ? false : state.previousEnabled === true,
    defaultTarget: state.defaultTarget ?? null,
    installedAt: state.installedAt ?? null,
    graphical: graphical_of(state.graphical),
  }
}
const base_name = (path) => String(path ?? '').split('/').pop()
export const unit_name = (path) => {
  const base = base_name(path)
  return UNIT_PATTERN.test(base) ? base : null
}
const foreign_unit = (unit) => unit !== null && unit !== DM_UNIT && unit !== DM_ALIAS
export const resolve_previous = ({ alias = null, enabled = [] } = {}) => {
  const from_alias = unit_name(alias)
  if (foreign_unit(from_alias)) return from_alias
  return enabled.find(foreign_unit) ?? null
}
const enable_steps = (unitPath, aliasPath, defaultTarget) => [
  ['systemctl', 'enable', DM_UNIT],
  ['ln', '-sfn', unitPath, aliasPath],
  ['systemctl', 'set-default', defaultTarget],
  ['systemctl', 'daemon-reload'],
]
export const enable_plan = (
  {
    previous = null,
    previousEnabled = false,
    unitPath = UNIT_PATH,
    aliasPath = ALIAS_PATH,
    defaultTarget = 'graphical.target',
    now = false,
  } = {},
) => {
  const disable = previous !== null && previous !== DM_UNIT && previousEnabled
    ? [['systemctl', 'disable', previous]]
    : []
  const restart = now ? [['systemctl', 'restart', DM_ALIAS]] : []
  return [...disable, ...enable_steps(unitPath, aliasPath, defaultTarget), ...restart]
}
const restore_previous_steps = ({ previous, previousPath, previousEnabled, aliasPath, now }) => {
  if (previous === null) return [['rm', '-f', aliasPath]]
  const steps = []
  if (previousPath === null) steps.push(['rm', '-f', aliasPath])
  if (previousEnabled) steps.push(['systemctl', 'enable', previous])
  if (previousPath !== null) steps.push(['ln', '-sfn', previousPath, aliasPath])
  if (now) steps.push(['systemctl', 'start', previous])
  return steps
}
export const restore_plan = (
  {
    previous = null,
    previousPath = null,
    previousEnabled = false,
    aliasPath = ALIAS_PATH,
    defaultTarget = 'graphical.target',
    oursEnabled = true,
    now = false,
  } = {},
) => {
  const disable = oursEnabled ? [['systemctl', 'disable', ...(now ? ['--now'] : []), DM_UNIT]] : []
  const restore = restore_previous_steps({ previous, previousPath, previousEnabled, aliasPath, now })
  const target = defaultTarget !== null ? [['systemctl', 'set-default', defaultTarget]] : []
  return [...disable, ...restore, ...target, ['systemctl', 'daemon-reload']]
}
