# dominux CLI, launcher and session

`dominux` is the user-facing command: a launcher TUI, an installer, an updater,
a session runner and a doctor. It is plain ESM on the jsrex runtime; it shells
out only through `rt:process` and writes only under the paths below.

```
dominux                  launcher TUI on a terminal, a summary otherwise
dominux session          start the server, the WM, the components and the apps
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
| `~/.config/dominux/session.json` | session configuration |
| `~/.config/dominux/sessions/<name>.json` | editable session profiles |
| `~/.config/dominux/theme/` | editable copies of the bundled theme assets |
| `/var/lib/dominux/dm.json` | display manager installed by `dominux dm` and the saved previous one |
| `~/.config/dominux/env` | optional systemd environment file |
| `~/.local/state/dominux/dominux.log` | server/session log |
| `~/.local/state/dominux/session.lock` | running session record |
| `~/.local/state/dominux/runtime` | private `XDG_RUNTIME_DIR` for the WM/apps |
| `~/.cache/dominux` | downloaded tarballs and staging |

`DOMINUX_ROOT` points at a prefix; the wrapper sets it for you. `XDG_*` are
honoured.

## Install

```sh
curl -fsSL https://dominux.hktr.de/install.sh | sh
```

The installer fetches `latest.json`, downloads the tarball, **verifies its
SHA-256**, extracts it, swaps `current` and links `~/.local/bin/dominux`. It
needs `curl`, `sha256sum`, `tar` and `find`; it does not need root. Read the
script at <https://dominux.hktr.de/install.sh> before piping it.

From a checkout:

```sh
jsrex run tools/dominux.js install --yes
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

Flags override the profile: `--session NAME`, `--wm NAME` (`none` to skip),
`--apps a,b`, `--nested` (host X instead of DRM/KMS), `--headless`,
`--refresh HZ`, `--service` (keep the server alive when a child exits),
`--plan` and `--dry-run` (print the exact command line).

The session gives the WM and apps a private `XDG_RUNTIME_DIR`
(`~/.local/state/dominux/runtime`) in a full session, so a second i3 on a fresh
display cannot collide with an IPC socket from another session. In nested mode
the host runtime directory is kept and only `I3SOCK` is redirected.

To stop a session, exit the WM or send it `SIGTERM`; its children are
terminated with it.

## Display manager

```sh
sudo dominux dm enable --now    # install, disable the old DM, become default
dominux dm status
sudo dominux dm disable --now   # restore the previous DM
sudo dominux dm uninstall
```

The system unit runs `dominux dm greeter` on `/dev/tty1`. The greeter lists the
profiles and human users, then hands the VT to `su` for authentication. The
previous manager is recorded in `/var/lib/dominux/dm.json`; `disable`/`restore`
re-enable it. Every write goes through `sudo install`; `--dry-run` prints the
commands.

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
