# Desktop bundles and the component policy

`dominux` boots a session from an **editable profile**. A profile names a window
manager, an app list and a set of components. Components are resolved at launch
time; nothing is downloaded and nothing is vendored unless a drop-in is present.

## Resolution order

| Mode | Meaning |
| --- | --- |
| `inherit` | Nested session: use the host's `DBUS_SESSION_BUS_ADDRESS`, `PIPEWIRE_REMOTE`, `PULSE_SERVER` or runtime socket. No daemon is spawned. |
| `system` | A binary on `PATH`. The session uses the host package. |
| `bundle` | A drop-in at `share/dominux/contrib/bundle/<component>/<binary>`. |
| `missing` | `dominux session --plan` reports it; the session continues without it. |

`--inherit` forces the first mode for daemons, `--bundle` prefers the third.
A nested session (`--nested`) inherits automatically, which is the point: inside
a host X session the bus, sound server, portals and keyring already exist.

## What is shipped

Only text, a few kilobytes:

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
| `dbus` | `dbus-daemon` | must match the host's libdbus and policy |
| `sound` | `pipewire` (+ `wireplumber`, `pipewire-pulse`), else `pulseaudio` | the ABI is the session bus; vendoring it is unsafe |
| `portal` | `xdg-desktop-portal` | activated on the session bus; needs a backend package |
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
  xdg-desktop-portal xdg-desktop-portal-gtk gnome-keyring feh
```

## Choosing a session

```sh
dominux session --plan                 # resolve components, print the plan
dominux session                        # the default dominux+i3 profile
dominux session --session minimal      # i3 + terminal only
dominux session --nested               # in a host X session, inherit services
dominux session --inherit              # force inheritance
```

Profiles are listed by `dominux session --session-list` and by the launcher's
**Session profiles** screen.

## Display manager

`dominux dm` installs `/etc/systemd/system/dominux-dm.service` on `tty1` and
switches the `display-manager.service` symlink to it. `dominux dm greeter` is
a two-stage boot: it starts the X server itself, writes a root-owned
MIT-MAGIC-COOKIE-1 file under `/run/dominux`, shows the graphical
`dominux greeter`, and on `login` hands the cookie to the chosen user and runs
`dominux session --attach :N` with that user's uid/gid. The session opens the
PAM session in its own process (service `dominux`, file
`/etc/pam.d/dominux`). Logging out returns to the greeter without restarting
the server. Without `/dev/dri/card*`, without the graphical greeter, or after
a non-zero/`unavailable` greeting, it falls back to the console picker on the
VT; when PAM or the service file is missing, that picker keeps the `su -l`
handoff, which asks for the password on the VT. `--graphical`/`--tui` force
the choice, and `dm enable --graphical|--tui` stores it in
`/var/lib/dominux/dm.json`.

```sh
sudo "$(command -v dominux)" dm install          # write the unit only
sudo "$(command -v dominux)" dm enable --now     # make it the default and start it
sudo "$(command -v dominux)" dm status
sudo "$(command -v dominux)" dm restore --now    # switch back
sudo "$(command -v dominux)" dm uninstall
```

For a system-wide tree under `/opt` (recommended when `/home` is a separate
filesystem):

```sh
sudo env "PATH=$PATH" dominux install --prefix /opt/dominux --no-service
sudo /opt/dominux/current/bin/dominux dm enable --now --prefix /opt/dominux
/opt/dominux/current/bin/dominux dm status
sudo /opt/dominux/current/bin/dominux dm restore --now --prefix /opt/dominux
```

The previous manager (gdm, sddm, lightdm, lxdm, xdm, ly, greetd, …) is recorded
as its **resolved** unit name plus its unit path in
`/var/lib/dominux/dm.json`, and re-enabled by `disable`/`restore` along with
the alias and the old `systemctl get-default` target. With no previous manager
restore is still safe: it removes our alias and restores the saved target.
Root-owned files are written through `sudo install`; `--dry-run` prints every
command.

The greeter authenticates through `rt:auth`/PAM; in the graphical path the
password is checked inside the greeter process and the session opens the PAM
session in its own process. If PAM is unavailable the console picker hands the
VT to `su`. If a seat manager refuses DRM master to a session started the `su`
way, log in on a TTY and run `dominux session` instead; the unit can still be
the graphical default. Selecting **Restore previous display manager** inside
the console picker schedules the switch in a transient `systemd-run` unit, so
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
  device ACL applies. The `su -l` fallback is not a logind session and does not
  receive the ACL, so on that path the user must still be in the `input` group
  or the session must be started from a real seat session.
- **`dominux.service`** is a *user* unit and runs the session as the invoking
  user; the same group/ACL rule applies.

Without readable devices the session still starts and XTEST/synthetic events
work, but the physical keyboard and pointer do not. The server prints the exact
`usermod` command at startup. Opening the device through logind's `TakeDevice`
D-Bus call would avoid root and group membership, but it needs a D-Bus/polkit
dependency and is not implemented; the group and seat paths above are the
supported ones.

## Air-gapped or minimal images

Put a binary in the matching bundle directory and use `--bundle`:

```sh
share/dominux/contrib/bundle/wm/i3
share/dominux/contrib/bundle/launcher/rofi
share/dominux/contrib/bundle/terminal/st
```

No other change is needed: the resolver prefers the drop-in and the generated
theme still applies.
