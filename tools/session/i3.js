// i3 — the private, themed i3 config for a session. The defaults keep the
// shape the tests assert; a profile can swap the terminal, the launcher and the
// status command without touching the key bindings.

import { PALETTE } from './palette.js'
import { font_family } from './fonts.js'

export const WORKSPACES = 10
export const BASE_DPI = 96

// The tools the generated config may reference. The session can pass its own
// probe result; the defaults match the reference desktop (host1), which has all of
// these in PATH.
export const DEFAULT_TOOLS = Object.freeze(['i3-nagbar', 'pactl', 'scrot', 'xkill', 'xrandr'])

// Bar height, gaps and borders are pixel metrics, so they follow the panel's
// DPI; font sizes stay in points and are scaled by Xft.dpi from the session.
export const dpi_scale = (dpi) => Math.max(1, Math.min(3, (Number(dpi) || BASE_DPI) / BASE_DPI))
const px = (value, scale) => Math.max(1, Math.round(value * scale))

const has_tool = (tools, name) =>
  typeof tools?.has === 'function' ? tools.has(name) : (tools ?? []).includes(name)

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

const workspace_key = (number) => (number === 10 ? '0' : String(number))

const workspaces = (count = WORKSPACES) =>
  Array.from({ length: count }, (_, index) => {
    const number = index + 1
    const key = workspace_key(number)
    return [
      `bindsym $mod+${key} workspace number ${number}`,
      `bindsym $mod+Shift+${key} move container to workspace number ${number}`,
    ]
  }).flat()

const directions = ['Left', 'Down', 'Up', 'Right']

const focus_bindings = () => [
  ...directions.map((direction) => `bindsym $mod+${direction} focus ${direction.toLowerCase()}`),
  ...directions.map((direction) => `bindsym $mod+Shift+${direction} move ${direction.toLowerCase()}`),
]

const layout_bindings = () => [
  'bindsym $mod+h split h',
  'bindsym $mod+v split v',
  'bindsym $mod+s layout stacking',
  'bindsym $mod+w layout tabbed',
  'bindsym $mod+e layout toggle split',
  'bindsym $mod+Shift+f floating toggle',
  'bindsym $mod+space focus mode_toggle',
  'bindsym $mod+a focus parent',
]

const kill_bindings = (tools) => [
  'bindsym $mod+q kill',
  ...(has_tool(tools, 'xkill') ? ['bindsym --release $mod+Shift+q exec xkill'] : []),
]

const session_bindings = (tools) => [
  'bindsym $mod+Shift+c reload',
  'bindsym $mod+Shift+r restart',
  has_tool(tools, 'i3-nagbar')
    ? `bindsym $mod+Shift+e exec i3-nagbar -t warning -m 'Exit i3? This ends your X session.' -B 'Yes, exit' 'i3-msg exit'`
    : 'bindsym $mod+Shift+e exec i3-msg exit',
]

const media_bindings = (tools) => has_tool(tools, 'pactl') ? [
  'bindsym XF86AudioRaiseVolume exec pactl set-sink-volume @DEFAULT_SINK@ +5%',
  'bindsym XF86AudioLowerVolume exec pactl set-sink-volume @DEFAULT_SINK@ -5%',
  'bindsym XF86AudioMute exec pactl set-sink-mute @DEFAULT_SINK@ toggle',
  'bindsym XF86AudioMicMute exec pactl set-source-mute @DEFAULT_SOURCE@ toggle',
] : []

const display_bindings = (tools) => has_tool(tools, 'xrandr') ? [
  'bindsym XF86Display exec xrandr --auto',
  'bindsym XF86Explorer exec xrandr --auto',
] : []

const SCREENSHOTS = Object.freeze({
  maim: { full: 'maim', region: 'maim -s', window: null },
  scrot: { full: 'scrot', region: 'scrot -s', window: 'scrot -u' },
  import: { full: 'import -window root', region: 'import', window: null },
})

const screenshot_bindings = (tools) => {
  const tool = ['maim', 'scrot', 'import'].find((name) => has_tool(tools, name))
  if (tool === undefined) return []
  const { full, region, window } = SCREENSHOTS[tool]
  return [
    `bindsym Print exec ${full}`,
    ...(region === null ? [] : [`bindsym Shift+Print exec ${region}`]),
    ...(window === null ? [] : [`bindsym Ctrl+Print exec ${window}`]),
  ]
}

const keybindings = (terminal, launcher, tools) => [
  `bindsym $mod+Return exec ${terminal}`,
  `bindsym $mod+d exec ${launcher}`,
  ...kill_bindings(tools),
  'bindsym $mod+f fullscreen toggle',
  ...focus_bindings(),
  ...layout_bindings(),
  ...workspaces(),
  ...session_bindings(tools),
  ...media_bindings(tools),
  ...display_bindings(tools),
  ...screenshot_bindings(tools),
]

const modes = () => [
  'mode "resize" {',
  '    bindsym Left resize shrink width 10 px or 10 ppt',
  '    bindsym Down resize grow height 10 px or 10 ppt',
  '    bindsym Up resize shrink height 10 px or 10 ppt',
  '    bindsym Right resize grow width 10 px or 10 ppt',
  '',
  '    bindsym Return mode "default"',
  '    bindsym Escape mode "default"',
  '    bindsym $mod+r mode "default"',
  '}',
  '',
  'bindsym $mod+r mode "resize"',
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
  const tools = options.tools ?? DEFAULT_TOOLS
  const status = options.status ?? (options.statusConfig === undefined ? 'i3status' : `i3status -c "${options.statusConfig}"`)
  const scale = dpi_scale(options.dpi)
  return [
    `set $mod ${options.mod ?? 'Mod4'}`,
    '',
    `font pango:${font_family} 10`,
    '',
    ...keybindings(terminal, launcher, tools),
    '',
    ...modes(),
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
