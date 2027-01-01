# dominux CLI, launcher and session

`dominux` is the user-facing command: a launcher TUI, an installer, an updater,
a session runner and a doctor. It is built with `jsrex compile` into a
standalone executable; it shells out only through `rt:process` and writes only
under the paths below.

```
dominux                  launcher TUI on a terminal, a summary otherwise
dominux session          start the server, the WM, the components and the apps
dominux bar              run the shader-style status bar as a dock window
dominux display ...      show or set the live UI scale
dominux inspect ...      live server/bar/tray metrics (--watch, --json)
dominux overlay ...      toggle the on-screen FPS/performance HUD
dominux launcher ...     search applications, $PATH commands and ssh hosts
dominux dm ...           install/switch the systemd display manager
dominux bundle ...       list/install the host packages for a profile
dominux install          install this tree into ~/.local
dominux update           fetch, verify and install a release
dominux verify           re-hash the installed tree against the manifest
dominux service ...      systemd user units
dominux subsystem ...    list, inspect or plan the session subsystems
dominux audio ...        control the built-in sound server
dominux seat ...         read the multiseat config and per-seat plan
dominux mesh ...         control the mesh window proxy service
dominux doctor           inspect the machine and the install
dominux help [command]   general or per-command help
dominux version
```

Every command answers `-h` / `--help` (and `<command> help`) with its own
usage. Flags accept both `--flag value` and `--flag=value`.

## Paths

| Path | Meaning |
| --- | --- |
| `~/.local/share/dominux/versions/<version>` | installed trees |
| `~/.local/share/dominux/current` | symlink to the active version |
| `~/.local/bin/dominux` | symlink to `current/bin/dominux` |
| `~/.config/dominux/session.json` | session configuration, including the remembered `dpi` |
| `$XDG_RUNTIME_DIR/dominux/display.json` | live UI scale the server watches |
| `/dev/shm/dominux-inspect-<N>` (`inspect-*.json`) | tmpfs server, bar, tray and overlay snapshots for `inspect`/`overlay` |
| `~/.config/dominux/sessions/<name>.json` | editable session profiles |
| `~/.config/dominux/bar.json` | the status bar's height, position, fps, tray and theme |
| `~/.config/dominux/theme/` | editable copies of the bundled theme assets |
| `/var/lib/dominux/dm.json` | installed display manager, the resolved previous unit and its path |
| `/etc/dominux.json` | system config; `splash: true` enables the X-server boot splash |
| `/etc/pam.d/dominux` | generated PAM stack for the greeter (inlined, no `@include`) |
| `/etc/systemd/system/dominux-dm.service` | the display-manager unit (`display-manager.service` alias) |
| `/etc/default/grub.d/90-dominux-bootsplash.cfg` | GRUB quiet drop-in written by `--bootsplash` |
| `~/.config/dominux/env` | optional systemd environment file |
| `~/.local/state/dominux/dominux.log` | server/session log |
| `~/.local/state/dominux/session.lock` | running session record |
| `$XDG_RUNTIME_DIR/dominux/sessions/<session-id>` | private per-session runtime for the WM/apps/services |
| `~/.cache/dominux` | downloaded tarballs and staging |

`DOMINUX_ROOT` points at a prefix; a compiled binary discovers the prefix from
its own location, so the variable is optional. `XDG_*` are honoured.

## Install

```sh
curl -fsSL https://dominux.hktr.de/install.sh | sh
```

The installer fetches `latest.json`, downloads the release executable from
GitHub Releases, **verifies its SHA-256**, installs it under
`versions/<version>/bin/dominux`,
swaps `current` and links `~/.local/bin/dominux`. It needs `curl` and
`sha256sum` (`tar`, `find` and `install` only for legacy tarball releases); it
does not need root. Read the script at
<https://dominux.hktr.de/install.sh> before piping it.

From a checkout:

```sh
make standalone
dist/standalone/bin/dominux install --yes
jsrex run tools/dominux.js install --yes   # source-tree fallback
```

`--prefix DIR`, `--system` (units in the system scope), `--no-service`,
`--manager`, `--bootsplash`, `--now`, `--force` and `--dry-run` are supported.
An install copies the tree, writes `share/dominux/manifest.json` with a
SHA-256 per file, and never overwrites a version that a live session is using.
Running as root also writes `/etc/pam.d/dominux` from the host's `common-*`
stacks, inlined into one file (see the display-manager section).

### System integration: `--manager` and `--bootsplash`

Both flags are optional and write to `/etc`, so a system install runs them as
root. A non-root run installs the tree, changes nothing on the system, and
prints the exact `sudo ... install` command to rerun.

`--manager` installs and enables the dominux display manager:

- writes `/etc/systemd/system/dominux-dm.service` with `ExecStart` pointing at
  `<prefix>/current/bin/dominux dm greeter`, and `/etc/pam.d/dominux`
  (generated inline from the host `common-*` files, never an `@include`);
- disables the previous display manager, points
  `/etc/systemd/system/display-manager.service` at `dominux-dm.service`, and
  ensures the default target is `graphical.target`;
- records the resolved previous manager, its unit path, whether it was enabled
  and the old default target in `/var/lib/dominux/dm.json`;
- leaves the manager enabled for the next boot; add `--now` to start/restart it
  immediately (this replaces the current graphical session);
- is idempotent when `dominux-dm.service` is already the current manager: the
  first recorded previous manager is kept, and a second run reports no changes;
- rolls back with `sudo dominux dm restore --now --prefix DIR`, which disables
  `dominux-dm.service` (stopping it with `--now`), re-enables the recorded
  manager, recreates its `display-manager.service` symlink and restores the
  saved `systemctl get-default` target.

`--bootsplash` installs the dominux boot splash when no equivalent is present:

- skips if `plymouth` (binary, unit or active service) or another dominux
  splash unit/config is found; `--force` installs dominux's integration anyway;
- sets `"splash": true` in `/etc/dominux.json` (creating the file if missing)
  and removes `-nosplash` from `serverArgs` in `/var/lib/dominux/dm.json`;
- when `/etc/default/grub` exists, writes
  `/etc/default/grub.d/90-dominux-bootsplash.cfg` appending
  `quiet vt.global_cursor_default=0` to `GRUB_CMDLINE_LINUX_DEFAULT`, then runs
  `update-grub` when present; a second run finds the drop-in already present
  and does not rewrite it or rerun `update-grub`;
- does not need an initramfs image: the splash is painted by the X server that
  `dominux-dm.service` starts before the graphical greeter;
- `--now` with `--manager` starts the manager immediately; without `--manager`
  it is ignored. Roll back the manager with `dm restore --now` and the splash
  with the removal step below;
- to remove it: `sudo rm -f /etc/default/grub.d/90-dominux-bootsplash.cfg`,
  `sudo update-grub`, and set `"splash": false` in `/etc/dominux.json`.

Example system-wide install under `/opt` (reproduces a boot splash -> greeter ->
desktop host):

```sh
sudo env "PATH=$PATH" dominux install --prefix /opt/dominux --no-service \
     --manager --bootsplash
sudo /opt/dominux/current/bin/dominux dm status --prefix /opt/dominux
```

`--dry-run` prints every file write and `systemctl`/`ln`/`update-grub` command
without changing anything. `dominux update` refreshes only the installed tree
and leaves an existing display manager and splash setup in place; pass
`--manager` or `--bootsplash` to `update` only when you want it to refresh
those system files too.

## Update and verify

```sh
dominux update --check --json   # report current vs latest, no writes
dominux update                  # download, verify, extract, swap
dominux update --force          # reinstall the current version
dominux verify                  # 214 files match ...
```

The download is hashed **before** extraction, the extracted tree is verified
against its manifest, and only then is `current` moved. A failure leaves the
old version in place. `--version V` installs a published version other than
latest.

`update` targets the install it is running from (the prefix above
`versions/<version>/bin/dominux`), so the system install under `/opt/dominux`
updates with `sudo /opt/dominux/current/bin/dominux update`. If a
`dominux-dm.service` is installed for another prefix, `update` points that out
and prints the exact command to update the desktop install; restart the
display manager (or log out and back in) to switch sessions to the new version.

Paranoid mode: set `DOMINUX_REQUIRE_SIGNATURE=1` and keep a minisign public key
in `latest.json` (`minisign`/`sig`); the updater then fails closed if the
signature cannot be verified. The build side signs with
`scripts/build-release.sh --sign` and `DOMINUX_MINISIGN_KEY`.

## Inspect and overlay

`dominux inspect` reads the live `inspect-*.json` snapshots written next to the
tmpfs directory `/dev/shm/dominux-inspect-<N>`: server tick work and phase costs, composition time and damage
rect count, scanout flip intervals, p95 and dropped frames per head, XPresent
pipeline latency per client (receive to completion, fence wait, paint, frame
queue and completion lag), the last 120 server trace events (compose, flip,
flip done, present), per-bar render/present cost and the last tray menu timing
marks. `--watch` refreshes continuously (`--interval MS`), `--trace [N]` prints
recent trace events (`--category NAME` filters), `--json` prints the raw
summary, and `--dir` points at another runtime directory.

`dominux inspect --profile [MS]` attaches to the live server's V8 inspector,
samples the CPU for `MS` milliseconds and prints the hottest functions with
self time and source location (`--json` prints the rows, `--port HOST:PORT`
picks another endpoint). The server only accepts the inspector when it was
started with `--inspect=HOST:PORT`, which the session server takes from
`DOMINUX_SERVER_INSPECT` (for example in `~/.config/dominux/env`) or from
`inspect` in the session config.

`dominux overlay toggle` opens or closes the small click-through FPS/performance
HUD (FPS, frame interval, dropped frames, compose/tick cost and a frame-time
graph). It is a separate process and window; `on`, `off`, `toggle` and `status`
are the verbs. The default i3 config binds `$mod+Shift+F12` to
`dominux overlay toggle`. The snapshots are written once per second and the
overlay redraws only when its values change, so the feed stays off the
per-tick path; the server instruments phases and scanout flips with counters
only.

## Session

```sh
dominux session --plan
dominux session --session minimal
dominux session --nested
dominux session --wayland
dominux session --dbus=builtin
dominux session --attach :1 --session dominux --user alice
```

starts the server, waits for `/tmp/.X11-unix/X<N>`, then resolves the profile's
components and runs the window manager, the session services and the apps with
`DISPLAY` set. Logs go to `~/.local/state/dominux/dominux.log`. On first use it
writes `~/.config/dominux/session.json` and one editable profile per built-in
under `~/.config/dominux/sessions/`:

```json
{
  "display": 1,
  "noauth": true,
  "nested": false,
  "headless": false,
  "refresh": null,
  "session": "dominux",
  "wm": null,
  "apps": null,
  "serverArgs": []
}
```

Components (`wm`, `launcher`, `terminal`, `dbus`, `sound`, `portal`, `secrets`,
`wallpaper`) are resolved as **inherit → builtin → system → bundle → missing**;
a disabled component is reported as `disabled`. The default full session uses
the built-in `dbus` worker on `<runtime>/bus` and the built-in `portal` worker
for `org.freedesktop.portal.Desktop`; nested sessions inherit the host bus,
portal and sound server. `--inherit` forces inheritance, `--builtin` prefers a
built-in worker, `--system` skips built-in workers, and `--bundle` prefers
`share/dominux/contrib/bundle/<id>/`. `--dbus=builtin` selects the built-in
session bus explicitly and `--dbus=external` skips it in favour of a host
`dbus-daemon`; `"services": {"dbus": "off"}` disables it. The bus is non-fatal
and becomes ready through `$NOTIFY_SOCKET`; a failed bus logs and degrades its
dependents without ending the session or the X server. `--plan` prints the
result. See [`BUNDLES.md`](./BUNDLES.md) and [`DBUS.md`](./DBUS.md).

A profile with `"bar": true` also starts `dominux bar` on the session display.
The generated i3 config has no `bar {}` block, so i3bar/i3status are not used;
the dominux bar is a dock window and i3 reserves its strut. `bare` sets
`"bar": false`. See [`BAR.md`](./BAR.md).

Flags override the profile: `--session NAME`, `--wm NAME` (`none` to skip),
`--apps a,b`, `--nested` (host X instead of DRM/KMS), `--headless`,
`--refresh HZ`, `--service` (keep the server alive when a child exits),
`--wayland` (serve the waylandX socket and export `WAYLAND_DISPLAY` /
`XDG_SESSION_TYPE=wayland` to apps; the same as `session.json{"wayland":true}`),
`--dbus=builtin|external`, `--builtin` / `--system` / `--bundle` / `--inherit`,
`--plan` and `--dry-run` (print the exact command line). `--wayland` runs
only when `libdominux-wl.so.1` is present; otherwise the session stays X11.

Seat and fast-switch flags feed the server through `tools/session/seat.js`:
`--seat NAME`, `--cards LIST` (alias `--card`), `--outputs LIST` (alias
`--output`), `--inputs LIST` (alias `--input`), `--vt N|none`,
`--vt-mode handover|seat|none`, `--auth FILE` (alias `--auth-file`),
`--auth-dir DIR`, `--display-file PATH`, `--lease`, `--lease-fd N`,
`--lease-socket PATH`, `--no-auto-activate`/`--auto-activate`. `--own-server`
marks the session as the server owner (the DM sets `DOMINUX_OWN_SERVER=1`): with
an auth file it drops the default `-noauth`, and it cannot be combined with
`--attach`. `--park` (and `--fast-switch`) keep a `handover`/`seat` server on its
VT, display and cookies after logout so the same seat can resume it through
logind or VT activation (see `dominux dm`).

`--attach :N` (or `--existing`, which reads `$DISPLAY`) joins an X server
someone else started — the display manager does this. The socket must already
exist; the session never starts a server, never takes the display lock and
never removes the socket or the lock on exit. It runs the same components with
the same supervision, waits for the window manager to exit, stops only the
children it started, opens the PAM session in the session process (so
`XDG_SESSION_ID` reaches the children) and closes it on exit. `--user NAME`
names the PAM user, which the DM passes for the login it just authenticated.

The session keeps the user's `XDG_RUNTIME_DIR` (`/run/user/<uid>`) so
`systemctl --user` and other systemd user tools reach the user manager, and
puts its own private runtime under `$XDG_RUNTIME_DIR/dominux/sessions/<id>`
(`I3SOCK`, the built-in bus, sound and control sockets), so a second i3 on a
fresh display cannot collide with an IPC socket from another session. In nested
mode the host runtime directory is kept and only `I3SOCK` is redirected.

To stop a session, exit the WM or send it `SIGTERM`; its children are
terminated with it.

## Display scale

```sh
dominux display                 # 1.50x  (1500 milli, 144 dpi)  /run/user/1000/dominux/display.json
dominux display --json          # {"milli":1500,"dpi":144,"path":"..."}
dominux display 1.5             # shorthand for `display scale 1.5`
dominux display scale 150%
dominux display scale 144dpi
```

The scale is written atomically to `$XDG_RUNTIME_DIR/dominux/display.json`, the
one record the server, the bar and the launcher all read. 1000 milli is 1x;
the value is clamped to 750..3000. `dpi` and `milli` are the same number in
different units (`dpi = milli * 96 / 1000`).

A set also stores `dpi` in `~/.config/dominux/session.json` so the next session
starts at the same size. The session runner writes the display file itself
before spawning the bar and the launcher, and keeps merging `Xft.dpi` into the
X resources as before. An unparsable value or unknown subcommand prints one
line to stderr and exits 2.

## Display manager

The display manager is a **system** unit written to
`/etc/systemd/system/dominux-dm.service`. It runs `dominux dm greeter`, which
is a two-stage boot:

1. The DM starts the X server itself (the same server command the session
   uses, on `--display` or the `display` field in
   `/var/lib/dominux/dm.json`, default `:1`), waits for
   `/tmp/.X11-unix/X<N>` and writes a root-owned `0600`
   MIT-MAGIC-COOKIE-1 authority file under `/run/dominux`. The server runs
   with `-auth` and that cookie. To let any local client reach the socket while
   the cookie still gates access, the server binds `/tmp/.X11-unix/X<N>` mode
   `0777`, and the DM prepares `/run/dominux/seats/seat0` mode `1777` for the
   per-user display state written by the session. The authority entries keep
   their cookie bytes across reads (the arena-backed view and the xauth decoder
   copy them), so the server accepts the greeter and the logged-in session
   without auth failures.
2. It runs `dominux greeter --display :N --auth FILE [--session PROFILE]`,
   reads the single JSON line the greeter prints, and on `login` hands the
   cookie to the user (`chown`, mode `0600`), then starts
   `dominux session --attach :N --session PROFILE --user NAME` with that
   user's uid/gid, `XAUTHORITY` and the `DOMINUX_PAM_*` variables. The
   session opens the PAM session in its own process, so `pam_systemd`
   registers it against the session pid.

The graphical greeter is the only login screen in the DM. It lists only human
accounts (uid 1000–59999 with a real login shell; root is used only when no
human account exists), and offers the session chooser from the built-in
profiles (`dominux (i3)`, `minimal`, `bare server`) plus any per-user
`~/.config/dominux/sessions/*.json`. Keys: `TAB`/`Shift+TAB` switches user,
`LEFT`/`RIGHT` (or a click on the session row) switches session, `F10` opens
power, `Enter` signs in, `Esc` clears the password or closes the menu. There
is no `ESC` console action and no `console` protocol result.

When the session ends the DM stops the session's children, returns to the
greeter **on the same server** and never restarts it. The loop ends on
`reboot`, `poweroff` or termination; the server is stopped then with a short
0.5 s grace, so `systemctl stop dominux-dm` returns quickly. A greeter that is
missing, exits non-zero or prints `unavailable` makes the DM log an error and
exit nonzero for a restart; it never falls back to a console picker. The
console picker is available only when explicitly requested with `--tui` (or
`graphical: false` in `/var/lib/dominux/dm.json`, persisted by `dm enable`); in
that mode it keeps the `su -l` handoff when PAM is unavailable.

Graphical mode is the default when `/dev/dri/card*` exists and the greeter is
installed. `--graphical`/`--tui` override it; `--display` and `--session NAME`
configure the loop (the greeter's initial session; the user can still change
it on the login screen).

`dominux install` writes `/etc/pam.d/dominux` when it runs as root (or under a
`--root` test tree) and prints a warning when it does not; `dominux dm install`
writes it with the unit. The file is generated **inline** by `read_pam_service`:
the host's `common-auth`/`common-account`/`common-password`/`common-session`
stacks are read under the system root, their comments are stripped and every
`@include`/`include` is expanded, then the result is written as one explicit
stack (falling back to the bundled template for a missing type or when no
`common-*` files exist). The installed file therefore contains no `@include`
and works with the distro's `pam_unix`, `pam_faillock` and `pam_systemd`
policies. In the graphical path the DM owns the
`/run/dominux/xauthority-greeter-*` file and hands it to the logged-in user;
the explicit `--tui` picker still writes one entry per session (`~/.Xauthority`
when it runs as the user, a root-owned `/run/dominux/xauthority-*` file when it
runs as root) and passes `XAUTHORITY` to the session. A plain `dominux session`
keeps the server's `-noauth` default; the DM's server runs with `-auth` and the
cookie.

Per-user install (the home directory must be mounted before the DM starts):

```sh
sudo "$(command -v dominux)" dm install          # write the unit, do not switch
sudo "$(command -v dominux)" dm enable --now     # install, become default, start it
sudo "$(command -v dominux)" dm status
sudo "$(command -v dominux)" dm restore --now    # switch back to the saved manager
sudo "$(command -v dominux)" dm uninstall        # switch back and remove the unit
```

System-wide install under `/opt`, safe for a machine whose `/home` is a
separate filesystem:

```sh
sudo env "PATH=$PATH" dominux install --prefix /opt/dominux --no-service
sudo /opt/dominux/current/bin/dominux dm enable --now --prefix /opt/dominux
/opt/dominux/current/bin/dominux dm status
sudo /opt/dominux/current/bin/dominux dm restore --now --prefix /opt/dominux
```

Always run the same `dominux` binary and pass the same `--prefix` to every
verb; `sudo dominux` alone may resolve a different install. `--dry-run` prints
every `install`, `ln` and `systemctl` command without changing anything.

For a machine with more than one human user, prefer the `/opt` install: the
unit runs as root and the chosen user's session must be able to read the same
tree, while a per-user home may be unmounted or mode 0700 at boot.

Switching records the **resolved** previous manager and its real unit path in
`/var/lib/dominux/dm.json`:

```json
{
  "previous": "sddm.service",
  "previousPath": "/usr/lib/systemd/system/sddm.service",
  "previousEnabled": true,
  "defaultTarget": "graphical.target",
  "installedAt": "2026-10-31T00:00:00.000Z"
}
```

`enable` disables the previous manager and points the
`display-manager.service` symlink at `dominux-dm.service`. `--now` restarts it
immediately. `disable`/`restore` re-enable the recorded manager, recreate that
symlink and put the old `systemctl get-default` target back; with `--now` they
stop our service first. With no previous manager, restore simply removes our
alias and restores the target; both verbs are idempotent.

From the launcher choose **Display manager** (`dominux` on a terminal): the
same install, enable-now, enable-at-next-boot, switch-back and uninstall
entries. Off a terminal the launcher prints the command summary and never
changes system state.

## Bundles

```sh
dominux bundle list                 # package names for the default profile
dominux bundle install --dry-run    # print the package-manager command
sudo dominux bundle install         # apt/dnf/pacman/zypper/apk install
sudo dominux bundle install --session minimal
```

`bundle` never vendors heavy daemons. It maps component ids to the host package
names and calls the detected manager. The session itself only resolves and
spawns; see [`BUNDLES.md`](./BUNDLES.md).

## systemd user units

```sh
dominux service install --now     # write, enable and start
dominux service status
dominux service stop
dominux service log
```

Units are written to `~/.config/systemd/user`:

- `dominux.service` — `dominux session --service`, restart on failure.
- `dominux-dbus.service` + `dominux-dbus.socket` — the built-in session bus, or
  the opted-in `dominux-dbus-system.{service,socket}` pair for the system bus.
- `dominux-audio.service` + `dominux-audio.socket` — the built-in sound server.
- `dominux-update.service` + `dominux-update.timer` — a daily update check
  (`Persistent=true`, randomised by up to 6 h).

The catalog-derived units are installed with the real prefix and `Type=notify`
readiness; the session supervisor owns the session socket and keeps it across
worker restarts. `dominux subsystem install --scope=system` installs
`dominux-dbus-system.*` and `dominux-bluetooth.service` only when explicitly
requested. See [`systemd/README.md`](../systemd/README.md).

`--scope=system` writes to `/etc/systemd/system` through `sudo`;
`--dry-run` prints the units and commands without writing.

## Subsystems, audio, bluetooth, seat and mesh

```sh
dominux subsystem list|status [NAME…]|plan|start|stop|restart|log|install|doctor ...
dominux audio status|devices|default|volume|mute|profile|port|move|load-module|unload-module|suspend|rescan
dominux seat list|plan|status [SEAT]|config
dominux mesh status|list|share WINDOW|open WINDOW --peer NAME|move WINDOW --to NAME|service
```

- `subsystem` owns the catalog lifecycle: `list` resolves each service's mode,
  manager and scope; `status` reads the control socket, systemd, `services.json`
  or the catalog; `plan` prints the dependency order. Mutations (`start`,
  `stop`, `restart`, `enable`, `disable`), `log`, `install`, `uninstall` and
  `doctor` follow the same names. `install`/`uninstall` accept `--scope=user|system`
  and `--dry-run`; `--json` is accepted throughout.
- `audio` talks to the built-in sound server's control socket
  (`$XDG_RUNTIME_DIR/dominux/audio/control`, or `--socket PATH`): device/profile
  changes, stream moves, null-sink modules (`load-module`/`unload-module`),
  suspend/resume and `rescan`; flags select `--source`, `--stream`, `--name`,
  `--index`, `--direction` and `--pause`. `dominux audio status` prints stats,
  latency/RT/mlock, xruns and Bluetooth A2DP node counts.
- Bluetooth has no separate CLI verb: lifecycle is
  `dominux subsystem start|stop|status|install bluetooth` (the built-in
  `bluetooth` worker is system scope, requires `dbus-system`, serves
  `org.bluez`, and keeps its store in `/var/lib/dominux/bluetooth`). Optional
  profiles stay off unless enabled: `DOMINUX_BT_HFP=1`, `DOMINUX_BT_OBEX=1`,
  `DOMINUX_BT_PAN=1`; `DOMINUX_BT_ADAPTER=N` pins the controller and
  `DOMINUX_BT_BUS_ADDRESS` / `DOMINUX_BT_BUS` override the bus. `doctor` reports
  the `bluetooth-m6` and `bluetooth-audio` rows.
- `seat` reads `/etc/dominux/seats.json` (`--config PATH`) and per-seat runtime
  records under `/run/dominux/seats/` (`--run-dir DIR`): `list` merges config and
  state, `plan` assigns displays/VTs/cards/connectors/inputs/leases, `status`
  filters one seat with `--seat NAME` and `config` prints the parsed file. The
  root DM coordinator spawns one worker per seat and hosts the shared-GPU lease
  broker at `/run/dominux/seatd.sock`; there is no separate seat daemon.
- `mesh` talks to the user-scope mesh agent over
  `$XDG_RUNTIME_DIR/dominux/mesh/control` (`--socket PATH`) and manages
  `~/.config/dominux/mesh.json` (0600, `--config PATH`). `service init --id NAME`
  writes the config with `--listen HOST:PORT` (default `127.0.0.1:7444`),
  `--bind HOST` (host bind override; IPv4/IPv6/hostname) and `--auth cookie|none`
  (local X11 MIT-MAGIC-COOKIE policy). A non-loopback bind is explicit and
  warns; it requires cookie auth, and wildcard binds warn separately. Start the
  agent with `dominux subsystem start mesh`; `doctor` reports `mesh-policy`,
  `x11-bind`, `seat-auth` and `legacy-deps`.

DRM/KMS needs access to `/dev/dri/card0` (usually the `video`/`render` groups)
and the seat. If the user manager runs outside the seat, use the embedded rig
(`scripts/vmtest.sh`) or start the session from the VT.

## Server transport

The session runner starts the server with the local socket only. Start
`dominux --server` yourself for a direct TCP display:

```sh
bin/dominux --server -- -listen tcp :1
DISPLAY=host:1 xdpyinfo
xhost +192.0.2.7          # add one TCP peer to the access list
```

| Flag | Meaning |
| --- | --- |
| `-listen unix` | `/tmp/.X11-unix/XN` (default) |
| `-listen tcp` | `0.0.0.0:(6000 + N)` |
| `-listen all` | both |
| `-nolisten tcp` | remove a transport |
| `-port N` | override the TCP port |
| `-input LIST` | comma-separated `eventN`, device names, or paths |

Access control is enabled by default and `xhost` speaks the normal protocol.
`-input` is how two sessions split one machine's keyboards/pointers. See
[NETWORK.md](./NETWORK.md) for the security model.

Separate DRM devices make independent seats; each instance owns its own cursor,
focus, display number and input set, and a shared card can be split with KMS
leases through the DM coordinator (see `dominux seat` above):

```sh
bin/dominux --server -- -card /dev/dri/card0 -input 'event3,event5' :0
bin/dominux --server -- -card /dev/dri/card1 -input 'event4,event6' :1
```

`dominux seat plan` reads `/etc/dominux/seats.json` and produces the per-seat
card/output/input/VT/lease environment. XInput2 masters exist (`xinput
create-master`, `xinput attach`), while core input still routes per server.

## Doctor

```sh
dominux doctor
dominux doctor --json
```

Checks: Linux; `/dev/dri/card0` readable; `video`/`render` membership; Vulkan
loader and at least one ICD; resolved libraries and `native-libs` (manifest
presence/hash, optional libs degraded); `modules`; `third-party` notices;
`optional-deps`; `vendor-rung` (vendored wayland+libffi static); `native-sizes`;
`audio-service`, `audio-backend` (native engine, ALSA via `dlopen`, kernel sound,
`/dev/snd`) and `audio-a2dp`; `bluetooth-m6` (catalog/scope, mgmt native lib,
adapter count, bluez bus, vhci) and `bluetooth-audio`; `tray-services`
(notify/sni catalog `0600` control sockets, bar XEmbed dock, icon/popup libs);
`wayland-policy` and `wayland-host` (native lib, socket, vendored rung);
`mesh-policy` (0600 config, weak peer tokens, control/state, bind/auth warnings)
and `x11-bind` (loopback/network/wildcard, `-noauth`, Xauthority, xhost/access
control); `seat-config` (per-seat display/VT/card/input isolation),
`seat-devices` (sysfs/udev parser/netlink/`ID_SEAT`), `seat-leases` (lease socket
and kernel DRM lease support), `seat-logind`, `seat-auth` (root/user cookie
separation); `legacy-deps` (no libudev/Avahi required); `/tmp/.X11-unix`; the
systemd user manager; the service rows (`service-manager`, `services`,
`service-sockets`, `caps-devices`, `cgroups`, `unit-drift`); input devices;
session components; install integrity (manifest plus the first mismatch); and
the session config. Exit status is 0 only when every check passes.

## Launcher

`dominux` on a terminal opens the launcher: Home, Install / Repair, Update,
Services, Doctor, About. `↑↓`/`j k` move, `Enter` activates, `Esc` goes back
(or quits from Home), `1…9` jump, `?` toggles the key map, `q` quits. Actions
that need the terminal suspend the TUI, restore the tty, run, and redraw when
they return. Off a terminal the launcher prints a compact summary instead.

## Desktop launcher

`dominux launcher` is the window launcher: applications from the XDG data
dirs, executables on `$PATH`, hosts in `~/.ssh/config`, files, media,
collections, built-in launcher commands and plugin sources, searched with
Quicksilver's three-pane sentence (object, action, argument) and a ranking that
learns from what you pick. The catalog is served from the cache and rebuilt in
the background through a reactive store, so opening the window never waits for
a scan. The window is drawn by the launcher itself on X11, so a keystroke is a
rectangle fill, not a page render; `--webkit` draws the same view model in the
WebKit popup instead. `--settings` (or the **Launcher Settings** command) opens
the configuration dialog over `~/.config/dominux/launcher.json`. Plugins live in
`~/.config/dominux/plugins` and contribute catalog sources and typed actions.
`--print QUERY` prints the ranked rows, `--json` dumps the view model and
`--html` prints the page document, so the whole model can be inspected without
a window. See [`LAUNCHER.md`](./LAUNCHER.md).

## Troubleshooting

- **`i3: Could not create the IPC socket`** — another i3 already owns that
  runtime path. The session puts its IPC socket under
  `$XDG_RUNTIME_DIR/dominux/sessions/<id>/i3/ipc-socket`; if you run i3
  yourself, start it with its own `I3SOCK` or remove a stale
  `$XDG_RUNTIME_DIR/i3/ipc-socket.<pid>` whose PID is gone.
- **`the server did not open /tmp/.X11-unix/X<N>`** — the session prints the
  server log tail. Check `doctor` first (DRM permissions, Vulkan ICD). With no
  DRM device, use `dominux session --nested` on a host X display or
  `--headless`.
- **`BadColor` / a client dying on the default colormap** — an old build;
  update. The default colormap must be owned by the server, not by client 0.
- **`jsrex run` shows its own help for `dominux session -h`** — fixed: jsrex
  now hands everything after the entry to the script, so the CLI sees the
  flags.
- **Release or site push failures** — check the deploy node and credentials
  described in [`RELEASE.md`](./RELEASE.md); a wedged host or expired token
  looks like an auth failure.

## Auditing

The CLI is small and readable under `tools/`. The release is built by
`scripts/build-release.sh` from a clean tree with a pinned timestamp; the
tarball is reproducible, `manifest.json` records every file and tool version,
and `SHA256SUMS` plus `latest.json` publish the digest. `docs/RELEASE.md` has
the trust boundary and reproduce command.
