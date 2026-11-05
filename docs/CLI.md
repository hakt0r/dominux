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
dominux launcher ...     search applications, $PATH commands and ssh hosts
dominux dm ...           install/switch the systemd display manager
dominux bundle ...       list/install the host packages for a profile
dominux install          install this tree into ~/.local
dominux update           fetch, verify and install a release
dominux verify           re-hash the installed tree against the manifest
dominux service ...      systemd user units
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
| `~/.config/dominux/sessions/<name>.json` | editable session profiles |
| `~/.config/dominux/bar.json` | the status bar's height, position, fps, tray and theme |
| `~/.config/dominux/theme/` | editable copies of the bundled theme assets |
| `/var/lib/dominux/dm.json` | installed display manager, the resolved previous unit and its path |
| `~/.config/dominux/env` | optional systemd environment file |
| `~/.local/state/dominux/dominux.log` | server/session log |
| `~/.local/state/dominux/session.lock` | running session record |
| `~/.local/state/dominux/runtime` | private `XDG_RUNTIME_DIR` for the WM/apps |
| `~/.cache/dominux` | downloaded tarballs and staging |

`DOMINUX_ROOT` points at a prefix; a compiled binary discovers the prefix from
its own location, so the variable is optional. `XDG_*` are honoured.

## Install

```sh
curl -fsSL https://dominux.hktr.de/install.sh | sh
```

The installer fetches `latest.json`, downloads the release executable,
**verifies its SHA-256**, installs it under `versions/<version>/bin/dominux`,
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

`--prefix DIR`, `--system` (units in the system scope), `--no-service` and
`--dry-run` are supported. An install copies the tree, writes
`share/dominux/manifest.json` with a SHA-256 per file, and never overwrites a
version that a live session is using.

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

Paranoid mode: set `DOMINUX_REQUIRE_SIGNATURE=1` and keep a minisign public key
in `latest.json` (`minisign`/`sig`); the updater then fails closed if the
signature cannot be verified. The build side signs with
`scripts/build-release.sh --sign` and `DOMINUX_MINISIGN_KEY`.

## Session

```sh
dominux session --plan
dominux session --session minimal
dominux session --nested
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
`wallpaper`) are resolved as **inherit → system → bundle → missing**. Nested
sessions inherit the host bus and sound server; `--inherit` forces that and
`--bundle` prefers `share/dominux/contrib/bundle/<id>/`. `--plan` prints the result.
See [`BUNDLES.md`](./BUNDLES.md).

A profile with `"bar": true` also starts `dominux bar` on the session display.
The generated i3 config has no `bar {}` block, so i3bar/i3status are not used;
the dominux bar is a dock window and i3 reserves its strut. `bare` sets
`"bar": false`. See [`BAR.md`](./BAR.md).

Flags override the profile: `--session NAME`, `--wm NAME` (`none` to skip),
`--apps a,b`, `--nested` (host X instead of DRM/KMS), `--headless`,
`--refresh HZ`, `--service` (keep the server alive when a child exits),
`--plan` and `--dry-run` (print the exact command line).

`--attach :N` (or `--existing`, which reads `$DISPLAY`) joins an X server
someone else started — the display manager does this. The socket must already
exist; the session never starts a server, never takes the display lock and
never removes the socket or the lock on exit. It runs the same components with
the same supervision, waits for the window manager to exit, stops only the
children it started, opens the PAM session in the session process (so
`XDG_SESSION_ID` reaches the children) and closes it on exit. `--user NAME`
names the PAM user, which the DM passes for the login it just authenticated.

The session gives the WM and apps a private `XDG_RUNTIME_DIR`
(`~/.local/state/dominux/runtime`) in a full session, so a second i3 on a fresh
display cannot collide with an IPC socket from another session. In nested mode
the host runtime directory is kept and only `I3SOCK` is redirected.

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
   with `-auth` and that cookie.
2. It runs `dominux greeter --display :N --auth FILE`, reads the single JSON
   line the greeter prints, and on `login` hands the cookie to the user
   (`chown`, mode `0600`), then starts
   `dominux session --attach :N --session PROFILE --user NAME` with that
   user's uid/gid, `XAUTHORITY` and the `DOMINUX_PAM_*` variables. The
   session opens the PAM session in its own process, so `pam_systemd`
   registers it against the session pid.

When the session ends the DM stops the session's children, returns to the
greeter **on the same server** and never restarts it. The loop ends on
`console`, `reboot`, `poweroff` or termination; the server is stopped then.
`console` isolates `multi-user.target`, so the VT comes back as a text console.
A greeter that is missing, exits non-zero or prints `unavailable` makes the DM
stop the server and fall back to the console picker on the VT, which keeps the
`su -l` handoff when PAM is not available.

Graphical mode is the default when `/dev/dri/card*` exists and the greeter is
installed. `--graphical`/`--tui` (or `graphical: true|false` in
`/var/lib/dominux/dm.json`, persisted by `dm enable`) override it; `--display`
and `--session NAME` configure the loop.

`dominux install` writes `/etc/pam.d/dominux` when it runs as root and prints a
warning when it does not; `dominux dm install` writes it with the unit. The
file includes the distribution's `common-auth`/`common-account`/
`common-password`/`common-session` stacks, so password policy, `pam_faillock`
and `pam_systemd` stay in the distro's hands. In the graphical path the DM
owns the one `/run/dominux/xauthority-greeter-*` file and hands it to the
logged-in user; the console picker still writes one entry per session
(`~/.Xauthority` when it runs as the user, a root-owned `/run/dominux/xauthority-*`
file when it runs as root) and passes `XAUTHORITY` to the session. A plain
`dominux session` keeps the server's `-noauth` default; the DM's server runs
with `-auth` and the cookie.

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
- `dominux-update.service` + `dominux-update.timer` — a daily update check
  (`Persistent=true`, randomised by up to 6 h).

`--scope=system` writes to `/etc/systemd/system` through `sudo`;
`--dry-run` prints the units and commands without writing.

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

Two DRM devices make two independent seats today; each instance owns its own
cursor, focus, display number and input set:

```sh
bin/dominux --server -- -card /dev/dri/card0 -input 'event3,event5' :0
bin/dominux --server -- -card /dev/dri/card1 -input 'event4,event6' :1
```

One card with several outputs is not a seat split yet; the backend scans out one
CRTC. XInput2 masters exist (`xinput create-master`, `xinput attach`), but input
still routes to the core pointer/keyboard pair.

## Doctor

```sh
dominux doctor
dominux doctor --json
```

Checks: Linux; `/dev/dri/card0` readable; `video`/`render` membership; Vulkan
loader and at least one ICD; `jsrex` and the native shim libraries; a writable
`/tmp/.X11-unix`; the systemd user manager; install integrity (manifest plus
the first mismatch); and the session config. Exit status is 0 only when every
check passes.

## Launcher

`dominux` on a terminal opens the launcher: Home, Install / Repair, Update,
Services, Doctor, About. `↑↓`/`j k` move, `Enter` activates, `Esc` goes back
(or quits from Home), `1…9` jump, `?` toggles the key map, `q` quits. Actions
that need the terminal suspend the TUI, restore the tty, run, and redraw when
they return. Off a terminal the launcher prints a compact summary instead.

## Desktop launcher

`dominux launcher` is the window launcher: applications from the XDG data
dirs, executables on `$PATH` and the hosts in `~/.ssh/config`, searched with
Quicksilver's three-pane sentence (object, action, argument) and a ranking that
learns from what you pick. The window is drawn by the launcher itself on
X11, so a keystroke is a rectangle fill, not a page render; `--webkit` draws
the same view model in the WebKit popup instead. `--print QUERY` prints the
ranked rows, `--json` dumps the view model and `--html` prints the page
document, so the whole model can be inspected without a window. See
[`LAUNCHER.md`](./LAUNCHER.md).

## Troubleshooting

- **`i3: Could not create the IPC socket`** — another i3 already owns that
  runtime path. The session isolates `XDG_RUNTIME_DIR` for its children; if you
  run i3 yourself, start it with its own `XDG_RUNTIME_DIR` or remove a stale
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
- **Push/deploy failures on hktr.de** — see `the deployment guide`: a stale
  `/home/git/current` symlink and a wedged gateway look like auth failures.

## Auditing

The CLI is small and readable under `tools/`. The release is built by
`scripts/build-release.sh` from a clean tree with a pinned timestamp; the
tarball is reproducible, `manifest.json` records every file and tool version,
and `SHA256SUMS` plus `latest.json` publish the digest. `docs/RELEASE.md` has
the trust boundary and reproduce command.
