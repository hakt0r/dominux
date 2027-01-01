export const COMMAND_HELP = Object.freeze({
  ui: `dominux [ui]

the launcher. Arrow keys or j/k move, Enter selects, Esc goes back, q quits,
? shows the key map. Off a terminal it prints this summary instead.

flags: --plain`,
  session: `dominux session [flags]

start the X server, wait for its socket, then run the window manager, the
session components and the profile apps with DISPLAY set. The profile lives in
~/.config/dominux/sessions/<name>.json and is created on first use.

flags:
  --session NAME  session profile (default dominux; see --session-list)
  --session-list  print the available profiles and exit
  --display N     display number (default 1, first free)
  --attach :N     attach to an existing X server on :N (no server, no lock)
  --existing      attach to $DISPLAY instead
  --user NAME     PAM user for the attached session (the DM passes the login)
  --wm NAME       override the profile window manager ("none" to skip)
  --apps a,b      override the profile apps
  --inherit       use the host session for dbus, sound, portals and secrets
  --builtin       prefer built-in catalog workers
  --system        use host binaries instead of built-in workers
  --bundle        prefer share/dominux/contrib/bundle/<id>/ drop-ins
  --dbus=MODE     builtin (default, session bus) or external (host dbus-daemon)
  --wayland       serve the waylandX socket and export WAYLAND_DISPLAY
  --nested        run on the host X display instead of DRM/KMS
  --headless      no output device (software scanout)
  --refresh HZ    pin the frame rate
  --service       keep the server alive when a child exits
  --own-server    session owns its server (requires --auth with the DM env)
  --seat NAME     seat id (default $DOMINUX_SEAT / $XDG_SEAT / seat0)
  --cards LIST    comma-separated /dev/dri/cardN paths for this seat
  --outputs LIST  connectors assigned to this seat
  --inputs LIST   comma-separated eventN, device names or paths
  --vt N|none     VT number or none
  --vt-mode MODE  handover (default), seat or none
  --auth FILE     Xauthority for the seat server (aliases --auth-file)
  --auth-dir DIR  per-seat DM auth directory
  --display-file PATH  per-seat display scale/state file
  --lease         request a KMS lease from the DM broker
  --lease-fd N    use an inherited DRM lease fd
  --lease-socket PATH  lease broker socket (default /run/dominux/seatd.sock)
  --no-auto-activate / --auto-activate  control VT activation
  --park          keep the server on its VT for fast user switching
  --plan          print the resolved component plan
  --dry-run       print the exact command line and exit
  --stop          stop running session locks (optional --display N)

log: ~/.local/state/dominux/dominux.log`,
  mesh: `dominux mesh status|list|share|open|move|unshare|service [flags]

control the local mesh service over $XDG_RUNTIME_DIR/dominux/mesh/control and
manage ~/.config/dominux/mesh.json. Config is stored 0600; listen defaults to
loopback 127.0.0.1:7444. A non-loopback bind is allowed explicitly and warns;
prefer WireGuard/Tailscale over wildcard.

verbs:
  status                       service, listener and peer summary
  list                         local windows, shares, peers and open views
  share WINDOW [--peers A,B]   make a local window available to peers
  unshare WINDOW               stop accepting new subscribers
  open WINDOW --peer NAME      create a proxy view from a peer
  move WINDOW --to NAME        retarget an open view to another peer
  service [status|init|show]   inspect or initialize mesh.json

flags:
  --json           machine-readable output
  --socket PATH    control socket path
  --config PATH    mesh config path
  --peer NAME      peer for open
  --peers A,B      peers for share (default: all configured peers)
  --to NAME        target peer for move
  --id NAME        host id for service init
  --listen ADDR    listen address for service init (default 127.0.0.1:7444)
  --bind HOST      bind host for service init (IPv4/IPv6, overrides listen host)
  --auth MODE      X11 MIT-MAGIC-COOKIE policy: cookie (default) or none
  --force          overwrite an existing config on service init

service lifecycle: dominux subsystem start mesh`,
  seat: `dominux seat list|plan|status|config [flags]

  list                    configured seats with their runtime state
  plan                    per-seat display/VT/session/server plan
  status [SEAT]           runtime state from /run/dominux/seats/<seat>.json
  config                  read /etc/dominux/seats.json

flags:
  --json                  machine-readable output
  --config PATH           seat config path (default /etc/dominux/seats.json)
  --run-dir DIR           runtime root for seat state (default /run/dominux)
  --state-dir DIR         state root for session paths (default /var/lib/dominux)
  --lock-dir DIR          X lock directory for the plan probe (default /tmp)
  --seat SEAT             filter status to one seat`,
  audio: `dominux audio status|devices|default|volume|mute|profile|port|move|load-module|unload-module [flags]

  status                                  service status, stats and counts
  devices                                 list devices, profiles and active ports
  default [NAME]                          show or set the default sink/source
  volume [PERCENT]                        set volume on the default sink/source
  mute on|off                             mute or unmute the default sink/source
  profile DEVICE PROFILE                  set a card profile by index or name
  port DEVICE PORT [input|output]         select a card port
  move STREAM DEVICE [playback|record]    move a stream to a device
  load-module NAME [ARGS...]              load module-null-sink or module-null-source
  unload-module INDEX                     unload a null module
  suspend KIND ID|NAME on|off             suspend or resume a sink/source
  rescan                                  rescan devices (hotplug)

flags:
  --json            machine-readable output
  --socket PATH     control socket path override
  --source          target/source side for default, volume, mute
  --stream          target stream for volume, mute
  --name NAME       target endpoint or stream media name
  --index N         target endpoint or stream index
  --direction D     playback or record stream direction
  --pause           suspend instead of resume`,
  bar: `dominux bar [flags]

run the status strip: a shader-style dock window on the X display. It shows
i3 workspaces, the focused title, user@host, CPU/memory/network/battery and
temperature gauges, the network/bluetooth/energy tray elements, docked XEmbed
icons and the clock. The field is a WGSL compute pass on wgpu; without an
adapter it falls back to a software raster. The session starts it automatically
when the profile has "bar": true.

flags:
  --display N      display to connect to (default $DISPLAY, else :1)
  --socket PATH    X11 unix socket path instead of a display number
  --height PX      strip height (default 24)
  --width PX       strip width (default: full screen)
  --output NAME    run a single panel on this RANDR output
  --no-supervise   run one panel instead of one per output
  --position EDGE  top or bottom (default top)
  --fps HZ         animation and redraw rate (default 20)
  --scale N        force the text scale
  --no-tray        hide the tray elements and the icon dock
  --applets        keep the applet strip when the tray is disabled
  --dock-width PX  pixels reserved for docked icons (default 96, 0 disables)
  --no-sni         do not host StatusNotifierItems
  --no-notify      do not own org.freedesktop.Notifications
  --software       rasterise the field on the CPU instead of wgpu
  --config PATH    config file (default ~/.config/dominux/bar.json)
  --dump-config    print the default config and exit
  --probe          print whether navigator.gpu and a Vulkan adapter exist`,
  inspect: `dominux inspect [flags]

read the live server and bar metrics snapshots (tick work, compose time,
scanout FPS and intervals, dropped frames, present latency per client, the
last frame trace events, per-bar render/present cost and the last tray menu
timings). --watch redraws continuously.

flags:
  --watch           keep updating
  --interval MS     refresh interval for --watch (default 1000)
  --json            machine-readable snapshot
  --dir DIR         inspect snapshot directory
  --all             accept stale snapshots
  --trace [N]       include recent server trace events (default 40)
  --category NAME   filter trace events by category
  --profile [MS]    CPU-profile the live server over its V8 inspector (default 3000)
  --port HOST:PORT  inspector endpoint for --profile (default 127.0.0.1:9229)`,
  overlay: `dominux overlay [on|off|toggle|status] [flags]

toggle the small always-on-top FPS/performance HUD (FPS, frame interval,
dropped frames, compose/tick cost and a frame-time graph). The overlay is a
separate click-through window; it reads the inspect snapshots.

flags:
  --display :N      X display (default $DISPLAY)
  --json            machine-readable status
  --dir DIR         inspect snapshot directory

The session binds $mod+Shift+F12 to \`dominux overlay toggle\`.`,
  display: `dominux display [scale] [flags]

show or set the live UI scale. scale accepts a factor (1.5), a percentage
(150%) or a dpi (144dpi). The value is written to
$XDG_RUNTIME_DIR/dominux/display.json, which the server watches, and remembered
in session.json for the next session.

flags: --json    machine-readable output`,
  launcher: `dominux launcher [flags]

search applications, $PATH commands and ~/.ssh/config hosts. Type a fragment,
Enter runs the default verb, Tab walks into the verbs and then their argument;
ranking learns from what you pick.

flags:
  --print [QUERY]  run one query, print the ranked rows and exit
  --json           print the whole view model as JSON
  --html           print the page document for --print's query
  --dump-config    print the default launcher.json
  --config PATH    config file (default ~/.config/dominux/launcher.json)
  --settings       open the settings dialog
  --reindex        rebuild the catalog
  --no-desktop     skip .desktop entries
  --no-path        skip $PATH executables
  --no-hosts       skip ~/.ssh/config hosts`,
  install: `dominux install [flags]

install this tree into ~/.local/share/dominux/versions/<version>, write the
per-file manifest, point current/ at it and link ~/.local/bin/dominux.

flags:
  --prefix DIR    install prefix (default: this install's prefix, else ~/.local/share/dominux)
  --system        install the systemd units to the system scope
  --no-service    do not touch systemd
  --manager       install and enable dominux-dm as the display manager
  --bootsplash    install the dominux boot splash and console quieting
  --now           start/restart the display manager now (with --manager)
  --force         install the splash even when plymouth is present
  --yes           assume yes
  --dry-run       show the plan without writing

  --manager and --bootsplash write to /etc and need root (rerun with sudo).
  --manager writes the unit and an inline PAM stack (no @include), points
  display-manager.service at dominux-dm, ensures graphical.target, records
  the previous manager in /var/lib/dominux/dm.json and is idempotent;
  dominux dm restore --now rolls it back. --bootsplash leaves plymouth
  alone unless --force, sets splash in /etc/dominux.json, clears -nosplash
  from the DM state and adds a GRUB quiet drop-in (then update-grub); remove
  it with rm and update-grub.`,
  update: `dominux update [flags]
dominux verify [flags]

update fetches https://dominux.hktr.de/latest.json, downloads the release asset
from GitHub Releases, verifies its SHA-256 before installing, then swaps
current/ atomically. verify re-hashes
the installed tree. A live progress line shows speed and ETA while downloading;
a stalled stream times out and retries once.

flags:
  --check         report only (update)
  --json          machine-readable output
  --force         reinstall the current version
  --version V     install a specific published version
  --prefix DIR    install prefix to update (default: this install's prefix)
                  (verify also accepts --prefix to check an explicit tree)
  --manager       refresh the display manager after updating
  --bootsplash    refresh the boot splash after updating
  --dry-run       show the plan without network or writes

environment:
  DOMINUX_REQUIRE_SIGNATURE=1   fail closed unless the signature verifies`,
  service: `dominux service [verb] [flags]

verbs: install, uninstall, enable, disable, start, stop, restart, status, log,
list

flags:
  --scope=user|system   unit scope (default user)
  --now                 start after install/enable
  --dry-run             print what would run

internal: dominux service exec <worker> runs one builtin subsystem worker

units: dominux.service, dominux-update.service, dominux-update.timer`,
  subsystem: `dominux subsystem <verb> [flags]

verbs: list, status [name…], plan, start, stop, restart, enable, disable, log,
       install, uninstall, doctor

flags:
  --json    machine-readable output
  --scope=user|system  unit scope for install/uninstall (default user)
  --dry-run print install/systemctl commands without running them

list shows every catalog entry with its resolved mode, enabled state, active
state, manager and scope. status reports unit records, falling back from the
control socket to systemd, services.json and the catalog. plan prints the
ordered start plan (deps, mode, manager, sockets). doctor runs the service,
socket, capability, cgroup and unit-drift checks.`,
  doctor: `dominux doctor [flags]

probe the machine: Linux, /dev/dri, video/render groups, Vulkan loader/ICDs,
native libs, modules, notices, sizes and the vendored rung; audio service,
backend/ALSA/kernel sound and devices; bluetooth mgmt/adapters/audio; tray
notify/sni services; wayland host/socket; mesh config/control/state and policy;
X11 TCP bind/xhost/Xauthority; seat config/isolation/devices/leases/logind/auth;
service manager, sockets, caps, cgroups, unit drift; input devices; /tmp/.X11-unix;
systemd user manager, session components, install manifest and session config.

flags: --json    machine-readable output

exit: 0 when every check passes, 1 otherwise`,
  verify: `dominux verify [flags]

re-hash the installed tree against share/dominux/manifest.json.

flags: --prefix DIR   verify an explicit install prefix
       --json         machine-readable output`,
  dm: `dominux dm [verb] [flags]

manage the systemd display manager. enable installs the system unit, records
the resolved previous manager and points display-manager.service at dominux.
restore/disable put the recorded manager and alias back. The unit runs
\`dominux dm greeter\`, which owns the X server: it starts it with \`-auth\` and
a cookie, runs the graphical \`dominux greeter\`, writes the
MIT-MAGIC-COOKIE-1 authority file under /run/dominux, prepares the seat
directory, and attaches \`dominux session --attach :N --session PROFILE\` as the
chosen user. The greeter lists human accounts and offers the session chooser
(dominux, minimal, bare and per-user profiles): TAB/Shift+TAB switches user,
LEFT/RIGHT switches session, Esc clears the password or closes the power menu.
Logging out returns to the greeter without restarting the server; without DRM
or the graphical greeter it errors and exits nonzero instead of falling back to
a console picker (\`--tui\` keeps the console picker for explicit debugging).

verbs: install, enable, enable-now, make-default, disable, disable-now,
       restore, restore-now, status, uninstall, greeter

flags: --graphical  force the graphical loop (persisted by enable)
       --tui        force the console picker (persisted by enable)
       --display :N display for the graphical loop (default :1)
       --session N  initial session profile for the graphical loop
       --now        stop/start the manager as part of the switch
       --json       machine-readable status
       --dry-run    print the install/ln/systemctl commands
       --prefix DIR install prefix for the unit's ExecStart

state: /var/lib/dominux/dm.json (root-owned)`,
  greeter: `dominux greeter --display :N [--auth FILE] [--session NAME]

the graphical login screen. It draws on the X display the display manager owns,
asks for a user and password, offers the session chooser, authenticates through
rt:auth/PAM and prints exactly one JSON line on stdout before exiting:

  {"action":"login","user":"NAME","uid":N,"gid":N,"session":"PROFILE"}
  {"action":"reboot"}
  {"action":"poweroff"}
  {"action":"unavailable"}

TAB switches user, LEFT/RIGHT (or a click on the session row) switches session,
Esc clears the password or closes the power menu, F10 opens power. Exit 2 (or
\`unavailable\`) makes \`dominux dm greeter\` log an error and exit nonzero for a
restart; it never falls back to a console picker. --auth names the Xauthority
file the greeter uses to connect; --display is the number of the running
server; --session selects the initial profile.`,
  bundle: `dominux bundle [list|install] [flags]

list prints the host packages behind a profile's components; install runs the
detected package manager (apt, dnf, pacman, zypper, apk) with sudo.

flags: --session NAME   profile (default dominux)
       --dry-run         print the command without running it`,
})
export const help_for = (verb) => COMMAND_HELP[verb] ?? null
