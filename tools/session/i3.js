// i3 — the private, themed i3 config for a session. The defaults keep the
// shape the tests assert; a profile can swap the terminal, the launcher and the
// status command without touching the key bindings.

import { PALETTE } from './palette.js'

export const WORKSPACES = 8

const colors = (palette) => [
  '    colors {',
  `        background ${palette.bg}`,
  `        statusline ${palette.text}`,
  `        separator ${palette.border}`,
  `        focused_workspace  ${palette.accent} ${palette.surface} ${palette.accent}`,
  `        active_workspace   ${palette.border} ${palette.surface} ${palette.text}`,
  `        inactive_workspace ${palette.surface} ${palette.surface} ${palette.dim}`,
  `        urgent_workspace   ${palette.bad} ${palette.bad} ${palette.bg}`,
  '    }',
]

const workspace_bindings = () =>
  Array.from({ length: WORKSPACES }, (_, index) => {
    const workspace = index + 1
    return [
      `bindsym $mod+${workspace} workspace ${workspace}`,
      `bindsym $mod+Shift+${workspace} move container to workspace ${workspace}`,
    ]
  }).flat()

const keybindings = (terminal, launcher) => [
  `bindsym $mod+Return exec ${terminal}`,
  `bindsym $mod+d exec ${launcher}`,
  'bindsym $mod+Shift+q kill',
  'bindsym $mod+Shift+r restart',
  'bindsym $mod+Shift+e exec i3-msg exit',
  'bindsym $mod+f fullscreen toggle',
  ...workspace_bindings(),
]

const appearance = () => [
  'floating_modifier $mod',
  'focus_follows_mouse no',
  'focus_wrapping yes',
  '',
  'default_border pixel 2',
  'default_floating_border pixel 2',
  'smart_borders on',
  'smart_gaps on',
  'gaps inner 8',
  'gaps outer 4',
  '',
  'for_window [class=".*"] border pixel 2',
  'for_window [window_role="pop-up"] floating enable',
  'for_window [window_type="dialog"] floating enable',
]

const bar = (status, palette) => [
  'bar {',
  `    status_command ${status}`,
  '    position top',
  '    height 24',
  '    tray_output primary',
  ...colors(palette),
  '}',
]

export const i3_config = (options = {}) => {
  const palette = options.palette ?? PALETTE
  const terminal = options.terminal ?? 'i3-sensible-terminal'
  const launcher = options.launcher ?? 'dmenu_run'
  const status = options.status ?? (options.statusConfig === undefined ? 'i3status' : `i3status -c "${options.statusConfig}"`)
  return [
    `set $mod ${options.mod ?? 'Mod4'}`,
    '',
    'font pango:monospace 10',
    '',
    ...keybindings(terminal, launcher),
    '',
    ...appearance(),
    '',
    ...bar(status, palette),
    '',
  ].join('\n')
}

export const i3status_config = (palette = PALETTE) => [
  'general {',
  '    colors = true',
  '    interval = 5',
  `    color_good = "${palette.good}"`,
  `    color_bad = "${palette.bad}"`,
  `    color_degraded = "${palette.warn}"`,
  '}',
  '',
  'order += "load"',
  'order += "memory"',
  'order += "disk /"',
  'order += "tztime local"',
  '',
  'tztime local {',
  '    format = "%Y-%m-%d %H:%M"',
  '}',
  '',
  'load {',
  '    format = " load %1min"',
  '}',
  '',
  'memory {',
  '    format = " mem %used"',
  '}',
  '',
  'disk "/" {',
  '    format = " / %free"',
  '}',
  '',
].join('\n')

export const i3_config_dir = (state_dir, session = 'dominux') =>
  session === 'dominux' ? `${state_dir}/i3` : `${state_dir}/i3-${session}`

export const i3_status_path = (state_dir, session = 'dominux') =>
  `${i3_config_dir(state_dir, session)}/i3status.conf`

export const i3_config_path = (state_dir, session = 'dominux') =>
  `${i3_config_dir(state_dir, session)}/config`

export const i3_argv = (config_path) => ['i3', '-c', config_path]

export const wm_basename = (wm) => String(wm).trim().split(/\s+/)[0].split('/').pop()
