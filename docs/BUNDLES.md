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

`dominux dm` installs a systemd unit on `tty1` and switches
`display-manager.service` to it. The greeter lists the profiles and the human
users in `/etc/passwd`, then hands the VT to `su`; no PAM code is linked in.

```sh
sudo dominux dm enable --now    # make dominux-dm the default
dominux dm status               # current and saved manager
sudo dominux dm disable --now   # switch back
sudo dominux dm uninstall
```

The previous manager (gdm, sddm, lightdm, lxdm, xdm, ly, greetd, …) is recorded
in `/var/lib/dominux/dm.json` and re-enabled by `disable`/`restore`. The unit
writes root-owned files through `sudo install`; `--dry-run` prints every command.

The greeter is deliberately not a PAM/logind implementation: it runs on the VT
and hands it to `su`. If a seat manager refuses DRM master to a session started
that way, log in on a TTY and run `dominux session` instead; the unit can still
be the graphical default.

## Air-gapped or minimal images

Put a binary in the matching bundle directory and use `--bundle`:

```sh
share/dominux/contrib/bundle/wm/i3
share/dominux/contrib/bundle/launcher/rofi
share/dominux/contrib/bundle/terminal/st
```

No other change is needed: the resolver prefers the drop-in and the generated
theme still applies.
