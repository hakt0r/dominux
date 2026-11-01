// i3 — the private, themed i3 config for a session. The bar is dominux's own
// dock window, so there is no i3 bar block here; i3 reserves the strut the bar
// publishes. The key bindings keep the shape the tests assert.

import { font_family } from './fonts.js'

export const WORKSPACES = 8
export const BASE_DPI = 96

// Border and gap metrics follow the panel DPI; font sizes stay in points and
// are scaled by Xft.dpi from the session.
export const dpi_scale = (dpi) => Math.max(1, Math.min(3, (Number(dpi) || BASE_DPI) / BASE_DPI))
const px = (value, scale) => Math.max(1, Math.round(value * scale))

const WORKSPACE_KEYS = Object.freeze(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'])

const workspace_bindings = () =>
  WORKSPACE_KEYS.flatMap((key, index) => {
    const workspace = index + 1
    return [
      `bindsym $mod+${key} workspace number ${workspace}`,
      `bindsym $mod+Shift+${key} move container to workspace number ${workspace}`,
    ]
  })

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
  'bindsym $mod+h split h',
  'bindsym $mod+v split v',
  'bindsym $mod+s layout stacking',
  'bindsym $mod+w layout tabbed',
  'bindsym $mod+e layout toggle split',
  'bindsym $mod+Shift+f floating toggle',
  'bindsym $mod+space focus mode_toggle',
  'bindsym $mod+a focus parent',
  'bindsym $mod+Shift+c reload',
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
  '',
  `for_window [class=".*"] border pixel ${px(2, scale)}`,
  'for_window [window_role="pop-up"] floating enable',
  'for_window [window_type="dialog"] floating enable',
]

export const i3_config = (options = {}) => {
  const terminal = options.terminal ?? 'i3-sensible-terminal'
  const launcher = options.launcher ?? 'dmenu_run'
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
  ].join('\n')
}

export const i3_config_dir = (state_dir, session = 'dominux') =>
  session === 'dominux' ? `${state_dir}/i3` : `${state_dir}/i3-${session}`

export const i3_config_path = (state_dir, session = 'dominux') =>
  `${i3_config_dir(state_dir, session)}/config`

export const i3_argv = (config_path) => ['i3', '-c', config_path]

export const wm_basename = (wm) => String(wm).trim().split(/\s+/)[0].split('/').pop()
