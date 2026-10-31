// menus — the session and display-manager screens. Kept out of launcher.js so
// that file stays one concern: drawing and key handling.

import { paint, wrap } from './ansi.js'
import { palette } from './theme.js'
import { BUILTIN, profile_names } from '../session/profile.js'

const back = { id: 'back', label: 'Back', hint: 'Return to the launcher menu.' }

export const SESSIONS = Object.freeze([
  ...profile_names().map((name) => ({
    id: 'start-session',
    session: name,
    label: `Start ${BUILTIN[name].label}`,
    hint: BUILTIN[name].description,
  })),
  back,
])

export const DM = Object.freeze([
  {
    id: 'dm-status',
    dm: 'status',
    label: 'Display manager status',
    hint: 'Show the current display-manager.service target and the saved one.',
  },
  {
    id: 'dm-enable',
    dm: 'enable-now',
    label: 'Make dominux-dm the default now',
    hint: 'Install the unit, disable the current manager, point display-manager.service at ours and restart it.',
  },
  {
    id: 'dm-enable-boot',
    dm: 'enable',
    label: 'Make dominux-dm default at next boot',
    hint: 'Same switch without restarting the running display manager.',
  },
  {
    id: 'dm-disable',
    dm: 'disable-now',
    label: 'Switch back now',
    hint: 'Disable dominux-dm and re-enable the manager it replaced.',
  },
  {
    id: 'dm-install',
    dm: 'install',
    label: 'Install unit only',
    hint: 'Write /etc/systemd/system/dominux-dm.service without enabling it.',
  },
  {
    id: 'dm-uninstall',
    dm: 'uninstall',
    label: 'Uninstall unit',
    hint: 'Switch back, then remove the unit and the saved state.',
  },
  back,
])

const heading = (text) => paint(text, { color: palette.violet, bold: true })
const line = (text) => paint(text, { color: palette.text })
const dim = (text) => paint(text, { color: palette.dim })

const rows = (width, selected, prefix) => [
  heading(prefix),
  '',
  line(selected?.label ?? ''),
  ...wrap(selected?.hint ?? '', width).map(line),
]

export const sessions_detail = (width, selected) => [
  ...rows(width, selected, 'SESSION PROFILES'),
  '',
  dim(`profiles: ${profile_names().join(', ')}`),
  dim('Each profile is editable under ~/.config/dominux/sessions/.'),
]

export const dm_detail = (width, selected) => [
  ...rows(width, selected, 'DISPLAY MANAGER'),
  '',
  dim('All operations use systemd and sudo. --dry-run in the CLI prints them.'),
]
