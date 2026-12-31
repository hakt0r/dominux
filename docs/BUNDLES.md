# Desktop bundles and the component policy

`dominux` boots a session from an **editable profile**. A profile names a window
manager, an app list and a set of components. Components are resolved at launch
time; nothing is downloaded and nothing is vendored unless a drop-in is present.

## Resolution order

| Mode | Meaning |
| --- | --- |
| `inherit` | Nested session: use the host's `DBUS_SESSION_BUS_ADDRESS`, `PIPEWIRE_REMOTE`, `PULSE_SERVER` or runtime socket. No daemon is spawned. |
| `builtin` | A catalog built-in worker (`dbus`, `audio`, `bluetooth`, `sni`, `notify`, `portal`, `mesh` as `dominux service exec <name>`), managed by the session supervisor. |
| `system` | A binary on `PATH`. The session uses the host package. |
| `bundle` | A drop-in at `share/dominux/contrib/bundle/<component>/<binary>`. |
| `disabled` | The profile or `services.json` disabled the service; dependents degrade. |
| `missing` | `dominux session --plan` reports it; the session continues without it. |

`--inherit` forces the first mode for daemons, `--builtin` prefers the built-in
worker, `--system` skips built-in workers, and `--bundle` prefers the third.
A nested session (`--nested`) inherits automatically, which is the point: inside
a host X session the bus, sound server, portals and keyring already exist.

The default full session selects the built-in `dbus` worker. `--dbus=builtin`
selects it explicitly; `--dbus=external` skips it and resolves
`system` (`dbus-daemon`) then `bundle`, else `missing`. A profile can set the
same choice with `"services": {"dbus": "external"}` or `"off"`. `dbus-system` is
opt-in and never replaces a live host `/run/dbus/system_bus_socket`.

The `sni`, `notify` and `portal` catalog workers are also built in (session
scope), with `$XDG_RUNTIME_DIR/dominux/{sni,notify}/control` sockets where they
serve the bar. The built-in `portal` worker owns
`org.freedesktop.portal.Desktop` and implements Settings, NetworkMonitor,
Inhibit, PowerProfileMonitor, host Registry and Secret; Secret is delegated to
the session secret service so existing keyrings continue to work. Nested
sessions inherit the host portal, and `--system` or
`"services": {"portal": "system"}` uses an installed `xdg-desktop-portal`. The built-in sound
server (`audio` worker) exists and is selected with
`"services": {"audio": "builtin"}` or `--builtin` plus that service choice;
while `SYSTEM_UNTIL_BUILTIN_LANDS` is in `tools/session/services.js`, the
default session still prefers a host `pipewire`/`wireplumber` pair (then
`pulseaudio`) for `sound`.

## What is shipped

The bundle drop-ins and generated session assets are only text, a few kilobytes
(dominux itself also ships its native feature libraries and built-in workers):

| Asset | Path |
| --- | --- |
| i3 colours, gaps, key bindings | generated from `tools/session/i3.js` |
| rofi theme | `contrib/theme/rofi.rasi` |
| terminal palettes | `contrib/theme/Xresources`, `alacritty.toml`, `kitty.conf` |
| wallpaper | generated as a PPM by `tools/session/wallpaper.js` |
| profile defaults | `tools/session/profile.js`, written to `~/.config/dominux/sessions/` |

The profile files are written once and never overwritten, so the session is
yours to edit:

```json
{
  "name": "dominux",
  "label": "dominux (i3)",
  "wm": "i3",
  "theme": "dominux",
  "components": ["wm", "launcher", "terminal", "dbus", "sound", "portal", "secrets", "wallpaper"],
  "apps": [],
  "env": {}
}
```

## Components

| id | prefers | why it is not vendored |
| --- | --- | --- |
| `wm` | `i3`, then `openbox`, `fluxbox`, `twm` | i3 is a small system package and releases often |
| `launcher` | `rofi`, `bemenu`, `fuzzel`, `dmenu` | one binary, distro packaging is reliable |
| `terminal` | `st`, `alacritty`, `kitty`, `foot`, `wezterm`, then `xterm`/`urxvt` | “lightweight” differs per user; the theme follows the binary |
| `dbus` | built-in `dbus` worker, else `dbus-daemon` | the default session uses the MIT built-in broker; `--dbus=external` uses the host `dbus-daemon` |
| `sound` | `pipewire` (+ `wireplumber`, `pipewire-pulse`), else `pulseaudio`; built-in `audio` worker opt-in | the ABI is the session bus; the built-in worker is `libdominux-audio.so.1` with host ALSA via `dlopen` |
| `portal` | built-in `portal` worker, else `xdg-desktop-portal` | dominux serves the desktop portal itself; a host `xdg-desktop-portal` is only used when explicitly inherited or selected with `--system` |
| `secrets` | `gnome-keyring-daemon`, `kwalletd5/6` | a secret service is a PAM and bus integration |
| `wallpaper` | `feh`, `xwallpaper`, `hsetroot`, `nitrogen`, `display`, `xsetroot` | the file is generated; only the setter is needed |

Package names by distribution are in `tools/session/components.js`. `dominux
bundle` maps a profile's component ids to the detected package manager:

```sh
dominux bundle list
dominux bundle install --dry-run
sudo dominux bundle install
```

The equivalent manual command is, for example:

```sh
sudo apt install i3-wm rofi st dbus-daemon pipewire wireplumber \
  gnome-keyring feh
```

## Choosing a session

```sh
dominux session --plan                 # resolve components, print the plan
dominux session                        # the default dominux+i3 profile
dominux session --session minimal      # i3 + terminal only
dominux session --nested               # in a host X session, inherit services
dominux session --inherit              # force inheritance
dominux session --dbus=builtin         # explicit built-in session bus
dominux session --dbus=external        # host dbus-daemon, skip built-in
```

Profiles are listed by `dominux session --session-list` and by the launcher's
**Session profiles** screen.

## Display manager

`dominux dm` installs `/etc/systemd/system/dominux-dm.service` on `tty1` and
switches the `display-manager.service` symlink to it. `dominux dm greeter` is
a two-stage boot: it starts the X server itself, writes a root-owned
MIT-MAGIC-COOKIE-1 file under `/run/dominux` (the server binds
`/tmp/.X11-unix/X<N>` mode `0777` and runs `-auth cookie`; the DM prepares
`/run/dominux/seats/seat0` mode `1777` for the session's display state), shows
the graphical `dominux greeter`, and on `login` hands the cookie to the chosen
user and runs `dominux session --attach :N --session PROFILE` with that user's
uid/gid. The greeter lists only human accounts (uid 1000–59999 with a login
shell) and offers a session chooser (`dominux (i3)`, `minimal`, `bare server`
plus per-user profiles): `TAB` switches user, `LEFT`/`RIGHT` or a click on the
session row switches session, `Esc` only clears the password or closes the
menu. Logging out returns to the greeter without restarting the server. The
session opens the PAM session in its own process (service `dominux`, file
`/etc/pam.d/dominux`, generated inline from the host `common-*` stacks with all
includes expanded and no `@include`). Without `/dev/dri/card*`, without the
graphical greeter, or after a non-zero/`unavailable` greeting, the DM logs an
error and exits nonzero instead of falling back to a console picker; the
console picker runs only when explicitly requested with `--tui` (or
`graphical: false` in `/var/lib/dominux/dm.json`), where it keeps the `su -l`
handoff when PAM is unavailable. `--graphical`/`--tui` force the choice, and
`dm enable --graphical|--tui` stores it in `/var/lib/dominux/dm.json`.

```sh
sudo "$(command -v dominux)" dm install          # write the unit only
sudo "$(command -v dominux)" dm enable --now     # make it the default and start it
sudo "$(command -v dominux)" dm status
sudo "$(command -v dominux)" dm restore --now    # switch back
sudo "$(command -v dominux)" dm uninstall
```

For a system-wide tree under `/opt` (recommended when `/home` is a separate
filesystem), `install --manager --bootsplash` writes the unit, switches the
alias and target, records the previous manager, enables the dominux splash and
adds the GRUB quiet drop-in in one step:

```sh
sudo env "PATH=$PATH" dominux install --prefix /opt/dominux --no-service \
     --manager --bootsplash --now
/opt/dominux/current/bin/dominux dm status --prefix /opt/dominux
sudo /opt/dominux/current/bin/dominux dm restore --now --prefix /opt/dominux
```

`--manager` alone is the same switch without the boot splash; `--now` starts
or restarts the manager immediately. A second run is idempotent (it keeps the
first recorded previous manager and leaves current files alone), and
`dm restore --now` rolls the manager switch back to the recorded previous
manager, alias and default target. `--bootsplash` skips when plymouth (or
another dominux splash integration) is already present unless `--force` is
given; it writes `/etc/dominux.json` (`splash: true`), clears `-nosplash` from
`/var/lib/dominux/dm.json` and writes
`/etc/default/grub.d/90-dominux-bootsplash.cfg` when GRUB is installed (then
runs `update-grub`). To remove the splash: delete the drop-in, run
`update-grub`, and set `"splash": false` in `/etc/dominux.json`. `--dry-run`
prints every write and command. `dominux update` keeps the existing manager
and splash files; pass `--manager`/`--bootsplash` to update to refresh them
too.

The previous manager (gdm, sddm, lightdm, lxdm, xdm, ly, greetd, …) is recorded
as its **resolved** unit name plus its unit path in
`/var/lib/dominux/dm.json`, and re-enabled by `disable`/`restore` along with
the alias and the old `systemctl get-default` target. With no previous manager
restore is still safe: it removes our alias and restores the saved target.
Root-owned files are written through `sudo install`; `--dry-run` prints every
command.

The greeter authenticates through `rt:auth`/PAM; in the graphical path the
password is checked inside the greeter process and the session opens the PAM
session in its own process. The PAM service file is generated inline from the
host `common-*` stacks (includes expanded, no `@include`). If PAM is
unavailable the explicit `--tui` console picker hands the VT to `su`. If a seat
manager refuses DRM master to a session started the `su` way, log in on a TTY
and run `dominux session` instead; the unit can still be the graphical default.
Selecting **Restore previous display manager** inside the explicit `--tui`
console picker schedules the switch in a transient `systemd-run` unit, so
stopping `dominux-dm.service` cannot kill the restore halfway.

## Input devices and permissions

`/dev/input/event*` nodes are `root:input 0660` on a stock system. dominux opens
them read-only and non-blocking, so the process must be allowed to read them.

- **Manual or SSH session.** The invoking user is not on a logind seat, so udev
  never applies the `uaccess` ACL. Add the user to the `input` group and start a
  new login session:

  ```sh
  sudo usermod -aG input "$USER"
  ```

  Log out and back in (or `newgrp input` for the current shell) before starting
  dominux again. `dominux doctor` reports this as the `input-devices` row.
- **Logind seat session.** A session registered by logind on the active seat
  receives the device ACL automatically; no group membership is needed. A TTY
  login, or a display manager that creates a session, takes this path.
- **`dominux dm`.** The unit runs `dominux dm greeter` as root. The graphical
  path starts the X server and the graphical greeter as root; the session is
  spawned with the chosen user's uid/gid and opens the PAM session in its own
  process, so `pam_systemd` registers a real logind session on the seat and the
  device ACL applies. The `su -l` fallback of the explicit `--tui` picker is
  not a logind session and does not receive the ACL, so on that path the user
  must still be in the `input` group or the session must be started from a real
  seat session.
- **`dominux.service`** is a *user* unit and runs the session as the invoking
  user; the same group/ACL rule applies.
- **Logind device fds.** The server's `src/seat/logind-bus.js` client asks
  logind for `TakeDevice` (after `TakeControl`) when `XDG_SESSION_ID` or
  `DOMINUX_LOGIND_PID` identifies a logind session, receives the device fd via
  `SCM_RIGHTS` in `src/dbus`, and follows `PauseDevice`/`ResumeDevice` with
  release/resume. Without a session id it opens `/dev/input/event*` directly
  and needs the group or ACL above. `DOMINUX_DISABLE_LOGIND=1` forces the
  direct path.

Without readable devices the session still starts and XTEST/synthetic events
work, but the physical keyboard and pointer do not. The server prints the exact
`usermod` command at startup. The doctor prints the `input-devices` and
`seat-logind` rows so the active device path is visible.

## Air-gapped or minimal images

Put a binary in the matching bundle directory and use `--bundle`:

```sh
share/dominux/contrib/bundle/wm/i3
share/dominux/contrib/bundle/launcher/rofi
share/dominux/contrib/bundle/terminal/st
```

No other change is needed: the resolver prefers the drop-in and the generated
theme still applies.
