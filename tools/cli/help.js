// help — per-command usage printed by `dominux help <verb>` and `<verb> --help`.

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
  --bundle        prefer share/dominux/contrib/bundle/<id>/ drop-ins
  --nested        run on the host X display instead of DRM/KMS
  --headless      no output device (software scanout)
  --refresh HZ    pin the frame rate
  --service       keep the server alive when a child exits
  --plan          print the resolved component plan
  --dry-run       print the exact command line and exit

log: ~/.local/state/dominux/dominux.log`,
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
  --no-desktop     skip .desktop entries
  --no-path        skip $PATH executables
  --no-hosts       skip ~/.ssh/config hosts`,
  install: `dominux install [flags]

install this tree into ~/.local/share/dominux/versions/<version>, write the
per-file manifest, point current/ at it and link ~/.local/bin/dominux.

flags:
  --prefix DIR    install prefix (default ~/.local/share/dominux)
  --system        install the systemd units to the system scope
  --no-service    do not touch systemd
  --yes           assume yes
  --dry-run       show the plan without writing`,
  update: `dominux update [flags]
dominux verify [flags]

update fetches https://dominux.hktr.de/latest.json, verifies the binary
SHA-256 before installing, then swaps current/ atomically. verify re-hashes
the installed tree. A live progress line shows speed and ETA while downloading;
a stalled stream times out and retries once.

flags:
  --check         report only (update)
  --json          machine-readable output
  --force         reinstall the current version
  --version V     install a specific published version
  --prefix DIR    verify an explicit tree (verify)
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

units: dominux.service, dominux-update.service, dominux-update.timer`,
  doctor: `dominux doctor [flags]

probe the machine: Linux, /dev/dri, video/render groups, the Vulkan loader and
ICDs, the jsrex/shim libraries, /tmp/.X11-unix, the systemd user manager, the
session components, the install manifest and the session config.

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
\`dominux dm greeter\`, which owns the X server: it starts it, runs the
graphical \`dominux greeter\`, writes an MIT-MAGIC-COOKIE-1 authority file under
/run/dominux, and attaches \`dominux session --attach :N\` as the chosen user.
Logging out returns to the greeter without restarting the server; without DRM
or the graphical greeter it falls back to the console picker on the VT.

verbs: install, enable, enable-now, make-default, disable, disable-now,
       restore, restore-now, status, uninstall, greeter

flags: --graphical  force the graphical loop (persisted by enable)
       --tui        force the console picker (persisted by enable)
       --display :N display for the graphical loop (default :1)
       --session N  session profile for the graphical loop
       --now        stop/start the manager as part of the switch
       --json       machine-readable status
       --dry-run    print the install/ln/systemctl commands
       --prefix DIR install prefix for the unit's ExecStart

state: /var/lib/dominux/dm.json (root-owned)`,
  greeter: `dominux greeter --display :N [--auth FILE]

the graphical login screen. It draws on the X display the display manager owns,
asks for a user and password, authenticates through rt:auth/PAM and prints
exactly one JSON line on stdout before exiting:

  {"action":"login","user":"NAME","uid":N,"gid":N}
  {"action":"console"}
  {"action":"reboot"}
  {"action":"poweroff"}
  {"action":"unavailable"}

Exit 2 (or \`unavailable\`) tells \`dominux dm greeter\` to fall back to the
console picker on the VT. --auth names the Xauthority file the greeter uses to
connect; --display is the number of the running server.`,
  bundle: `dominux bundle [list|install] [flags]

list prints the host packages behind a profile's components; install runs the
detected package manager (apt, dnf, pacman, zypper, apk) with sudo.

flags: --session NAME   profile (default dominux)
       --dry-run         print the command without running it`,
})

export const help_for = (verb) => COMMAND_HELP[verb] ?? null
