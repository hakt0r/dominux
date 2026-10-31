// i3 — the private, themed i3 config for a session. The defaults keep the
// shape the tests assert; a profile can swap the terminal, the launcher and the
// status command without touching the key bindings.

import { PALETTE } from './palette.js'
import { font_family } from './fonts.js'

export const WORKSPACES = 8
export const BASE_DPI = 96

// Bar height, gaps and borders are pixel metrics, so they follow the panel's
// DPI; font sizes stay in points and are scaled by Xft.dpi from the session.
export const dpi_scale = (dpi) => Math.max(1, Math.min(3, (Number(dpi) || BASE_DPI) / BASE_DPI))
const px = (value, scale) => Math.max(1, Math.round(value * scale))

const colors = (palette) => [
  '    colors {',
  `        background ${palette.panel}`,
  `        statusline ${palette.text}`,
  `        separator ${palette.border}`,
  `        focused_workspace  ${palette.accent} ${palette.panel} ${palette.text}`,
  `        active_workspace   ${palette.border} ${palette.panel} ${palette.text}`,
  `        inactive_workspace ${palette.panel} ${palette.panel} ${palette.dim}`,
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

const DIRECTIONS = ['Left', 'Down', 'Up', 'Right']

const focus_bindings = () => DIRECTIONS.flatMap((direction) => [
  `bindsym $mod+${direction} focus ${direction.toLowerCase()}`,
  `bindsym $mod+Shift+${direction} move ${direction.toLowerCase()}`,
])

const media_bindings = () => [
  'bindsym XF86AudioRaiseVolume exec pactl set-sink-volume @DEFAULT_SINK@ +5%',
  'bindsym XF86AudioLowerVolume exec pactl set-sink-volume @DEFAULT_SINK@ -5%',
  'bindsym XF86AudioMute exec pactl set-sink-mute @DEFAULT_SINK@ toggle',
  'bindsym XF86AudioMicMute exec pactl set-source-mute @DEFAULT_SOURCE@ toggle',
]

const keybindings = (terminal, launcher) => [
  `bindsym $mod+Return exec ${terminal}`,
  `bindsym $mod+d exec ${launcher}`,
  'bindsym $mod+q kill',
  'bindsym --release $mod+Shift+q exec xkill',
  'bindsym $mod+Shift+r restart',
  'bindsym $mod+Shift+e exec i3-msg exit',
  'bindsym $mod+f fullscreen toggle',
  ...focus_bindings(),
  ...media_bindings(),
  ...workspace_bindings(),
]

const appearance = (scale) => [
  'floating_modifier $mod',
  'focus_follows_mouse no',
  'focus_wrapping yes',
  '',
  `default_border pixel ${px(2, scale)}`,
  `default_floating_border pixel ${px(2, scale)}`,
  'smart_borders on',
  'smart_gaps on',
  `gaps inner ${px(8, scale)}`,
  `gaps outer ${px(4, scale)}`,
  '',
  `for_window [class=".*"] border pixel ${px(2, scale)}`,
  'for_window [window_role="pop-up"] floating enable',
  'for_window [window_type="dialog"] floating enable',
]

const bar = (status, palette, scale) => [
  'bar {',
  `    status_command ${status}`,
  '    position top',
  `    height ${px(24, scale)}`,
  '    tray_output primary',
  ...colors(palette),
  '}',
]

export const i3_config = (options = {}) => {
  const palette = options.palette ?? PALETTE
  const terminal = options.terminal ?? 'i3-sensible-terminal'
  const launcher = options.launcher ?? 'dmenu_run'
  const status = options.status ?? (options.statusConfig === undefined ? 'i3status' : `i3status -c "${options.statusConfig}"`)
  const scale = dpi_scale(options.dpi)
  return [
    `set $mod ${options.mod ?? 'Mod4'}`,
    '',
    `font pango:${font_family} 10`,
    '',
    ...keybindings(terminal, launcher),
    '',
    ...appearance(scale),
    '',
    ...bar(status, palette, scale),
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
