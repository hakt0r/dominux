import { items as INSTALL } from './installer.js'
import { DM, SESSIONS } from './menus.js'
export const MODULES = {
  doctor: () => import('../cli/doctor.js'),
  update: () => import('../cli/update.js'),
  service: () => import('../cli/service.js'),
  install: () => import('../cli/install.js'),
  session: () => import('../cli/session.js'),
  dm: () => import('../cli/dm.js'),
}
export const BACK = { id: 'back', label: 'Back', hint: 'Return to the launcher menu.' }
export const HOME = Object.freeze([
  {
    id: 'session',
    label: 'Start session',
    hint: 'Hand the terminal to the compositor: a Vulkan-only X11 session on the bare KMS plane. No GL, no legacy.',
  },
  {
    route: 'sessions',
    label: 'Session profiles',
    hint: 'Start the default dominux+i3 session or a smaller profile. Each profile is an editable JSON file.',
  },
  {
    route: 'dm',
    label: 'Display manager',
    hint: 'Install dominux-dm as the systemd display manager, or switch back to the previous one.',
  },
  {
    route: 'install',
    label: 'Install / Repair',
    hint:
      'Write the runtime into ~/.local/share/dominux, refresh the systemd user units and link ~/.local/bin/dominux.',
  },
  {
    route: 'update',
    label: 'Update',
    hint: 'Compare the installed build with the release channel, verify the checksum and swap atomically.',
  },
  {
    route: 'services',
    label: 'Services',
    hint: 'Manage the systemd user units: enable, start, stop and inspect their state.',
  },
  {
    route: 'doctor',
    label: 'Doctor',
    hint: 'Probe the machine: DRM nodes, Vulkan ICDs, input devices and install integrity.',
  },
  { route: 'about', label: 'About', hint: 'Version, homepage and how to audit the tree yourself.' },
  { id: 'quit', label: 'Quit', hint: 'Close the launcher and return to the shell. Nothing is written.' },
])
export const UPDATE = Object.freeze([
  {
    id: 'update-check',
    label: 'Check for updates',
    hint: 'Ask the release channel for the newest manifest. The network is touched only when you ask.',
  },
  {
    id: 'update-install',
    label: 'Install update',
    hint: 'Download, verify and install the latest release over the current one.',
  },
  BACK,
])
export const SERVICES = Object.freeze([
  {
    id: 'service-enable',
    label: 'Enable units',
    hint: 'Install the systemd user units and link them into the default target.',
  },
  { id: 'service-start', label: 'Start units', hint: 'Start the dominux user units now.' },
  { id: 'service-stop', label: 'Stop units', hint: 'Stop the dominux user units now.' },
  { id: 'service-status', label: 'Status', hint: 'Print the units and their current state.' },
  BACK,
])
export const HELP = Object.freeze([
  ['↑ ↓ / j k', 'move the selection'],
  ['⏎', 'activate the selection'],
  ['1 … 9', 'quick jump to a row'],
  ['esc', 'back, or quit from home'],
  ['q', 'quit the launcher'],
  ['?', 'toggle this help'],
  ['^C', 'abandon the launcher'],
])
export const TITLES = Object.freeze({
  home: ['MENU', 'INSPECT'],
  update: ['RELEASE', 'RELEASE'],
  services: ['UNITS', 'UNITS'],
  install: ['INSTALL', 'PLAN'],
  doctor: ['CHECKS', 'DETAIL'],
  about: ['ABOUT', 'ABOUT'],
  sessions: ['PROFILES', 'DETAIL'],
  dm: ['DISPLAY', 'DETAIL'],
})
export const VIEWS = Object.freeze({
  home: HOME,
  update: UPDATE,
  services: SERVICES,
  install: INSTALL,
  about: [BACK],
  sessions: SESSIONS,
  dm: DM,
})
export const SERVICE_VERBS = Object.freeze({
  'service-enable': 'enable',
  'service-start': 'start',
  'service-stop': 'stop',
  'service-status': 'status',
})
export const DELTA = Object.freeze({ up: -1, down: 1, k: -1, j: 1 })
