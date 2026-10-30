// help — per-command usage printed by `dominux help <verb>` and `<verb> --help`.

export const COMMAND_HELP = Object.freeze({
  ui: `dominux [ui]

the launcher. Arrow keys or j/k move, Enter selects, Esc goes back, q quits,
? shows the key map. Off a terminal it prints this summary instead.

flags: --plain`,
  session: `dominux session [flags]

start the X server, wait for its socket, then run the window manager and the
session apps with DISPLAY set. Configuration lives in
~/.config/dominux/session.json and is created on first use.

flags:
  --display N     display number (default 1, first free)
  --wm NAME       window manager (default i3, "none" to skip)
  --apps a,b      comma-separated session apps
  --nested        run on the host X display instead of DRM/KMS
  --headless      no output device (software scanout)
  --refresh HZ    pin the frame rate
  --service       keep the server alive when a child exits
  --dry-run       print the exact command line and exit

log: ~/.local/state/dominux/dominux.log`,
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

update fetches https://dominux.hktr.de/latest.json, verifies the tarball
SHA-256 before extracting, verifies the extracted manifest, then swaps
current/ atomically. verify re-hashes the installed tree.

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
install manifest and the session config.

flags: --json    machine-readable output

exit: 0 when every check passes, 1 otherwise`,
  verify: `dominux verify [flags]

re-hash the installed tree against share/dominux/manifest.json.

flags: --prefix DIR   verify an explicit install prefix
       --json         machine-readable output`,
})

export const help_for = (verb) => COMMAND_HELP[verb] ?? null
