// units — the display-manager unit, the saved-state record and the switch
// decisions. Kept pure so the tests can assert them without systemd.

import { exec_line } from 'rt:service'

export const DM_UNIT = 'dominux-dm.service'
export const DM_ALIAS = 'display-manager.service'
export const UNIT_PATH = '/etc/systemd/system/dominux-dm.service'
export const ALIAS_PATH = '/etc/systemd/system/display-manager.service'
export const KNOWN_DMS = Object.freeze([
  'gdm.service', 'gdm3.service', 'sddm.service', 'plasmalogin.service', 'lightdm.service',
  'lxdm.service', 'slim.service', 'xdm.service', 'nodm.service', 'ly.service',
  'greetd.service', 'cosmic-greeter.service',
])

const UNIT_PATTERN = /^[A-Za-z0-9@_.-]+\.service$/

export const render_dm_unit = (root, { tty = 'tty1' } = {}) => `[Unit]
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

export const render_state = ({
  previous = null,
  previousPath = null,
  previousEnabled = false,
  defaultTarget = 'graphical.target',
  installedAt = null,
  graphical = null,
} = {}) => JSON.stringify({ previous, previousPath, previousEnabled, defaultTarget, installedAt, graphical }, null, 2) + '\n'

export const normalize_state = (state = {}) => {
  const previous = state.previous === DM_UNIT || state.previous === DM_ALIAS ? null : state.previous ?? null
  return {
    previous,
    previousPath: previous === null ? null : state.previousPath || null,
    previousEnabled: previous === null ? false : state.previousEnabled === true,
    defaultTarget: state.defaultTarget ?? null,
    installedAt: state.installedAt ?? null,
    graphical: state.graphical === true ? true : state.graphical === false ? false : null,
  }
}

export const unit_name = (path) => {
  const base = String(path ?? '').split('/').pop()
  return UNIT_PATTERN.test(base) ? base : null
}

export const resolve_previous = ({ alias = null, enabled = [] } = {}) => {
  const from_alias = unit_name(alias)
  if (from_alias !== null && from_alias !== DM_UNIT && from_alias !== DM_ALIAS) return from_alias
  return enabled.find((unit) => unit !== DM_UNIT && unit !== DM_ALIAS) ?? null
}

export const enable_plan = ({
  previous = null,
  previousEnabled = false,
  unitPath = UNIT_PATH,
  aliasPath = ALIAS_PATH,
  defaultTarget = 'graphical.target',
  now = false,
} = {}) => {
  const steps = []
  if (previous !== null && previous !== DM_UNIT && previousEnabled) steps.push(['systemctl', 'disable', previous])
  steps.push(['systemctl', 'enable', DM_UNIT])
  steps.push(['ln', '-sfn', unitPath, aliasPath])
  steps.push(['systemctl', 'set-default', defaultTarget])
  steps.push(['systemctl', 'daemon-reload'])
  if (now) steps.push(['systemctl', 'restart', DM_ALIAS])
  return steps
}

export const restore_plan = ({
  previous = null,
  previousPath = null,
  previousEnabled = false,
  aliasPath = ALIAS_PATH,
  defaultTarget = 'graphical.target',
  oursEnabled = true,
  now = false,
} = {}) => {
  const steps = []
  if (oursEnabled) steps.push(['systemctl', 'disable', ...(now ? ['--now'] : []), DM_UNIT])
  if (previous === null) {
    steps.push(['rm', '-f', aliasPath])
  } else {
    if (previousPath === null) steps.push(['rm', '-f', aliasPath])
    if (previousEnabled) steps.push(['systemctl', 'enable', previous])
    if (previousPath !== null) steps.push(['ln', '-sfn', previousPath, aliasPath])
    if (now) steps.push(['systemctl', 'start', previous])
  }
  if (defaultTarget !== null) steps.push(['systemctl', 'set-default', defaultTarget])
  steps.push(['systemctl', 'daemon-reload'])
  return steps
}
