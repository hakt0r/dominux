# systemd units

These files are the canonical copies. `dominux service install` renders the same
units with the real install prefix and writes them under
`~/.config/systemd/user` (or `/etc/systemd/system` with `--scope=system`).

| unit | scope | purpose |
| --- | --- | --- |
| `dominux.service` | user | runs `dominux session --service`; restarts on failure |
| `dominux-session.target` | user | wants the session subsystem sockets (`dominus-dbus.socket`, `dominux-audio.socket`, …) |
| `dominux-dbus.service` + `.socket` | user | built-in session bus (`dominux service exec dbus`), `Type=notify`, fd-activated |
| `dominux-portal.service` | user | built-in desktop portal (`dominux service exec portal`), owns `org.freedesktop.portal.Desktop` |
| `dominux-audio.service` + `.socket` | user | built-in sound server (`dominux service exec audio`), `Type=notify` |
| `dominux-dbus-system.service` + `.socket` | system (opt-in) | built-in system bus at `/run/dbus/system_bus_socket`, root-only, `Type=notify` |
| `dominux-bluetooth.service` | system (opt-in) | built-in Bluetooth stack (`dominux service exec bluetooth`), requires `dbus-system` |
| `dominux-update.service` | user | one-shot `dominux update` |
| `dominux-update.timer` | user | daily trigger with a 6h randomized delay |
| `dominux-dm.service` | system (rendered) | runs `dominux dm greeter` on `/dev/tty1` |

These files are rendered from the service catalog by `tools/service/render.js`, so
the unit type, `NotifyAccess`, sockets, modes, environment, cgroup limits and
dependencies follow the catalog definitions. Session-scope templates using
`%i` for instance names (`dominux-dbus@.service`, `dominux-audio@.socket`, …)
are produced with `options.template: true`. `dbus-system` is never enabled by
default and a live host `/run/dbus/system_bus_socket` always resolves to
`inherit`; `dominux subsystem install --scope=system` writes the opt-in system
units. Restarting the bus worker keeps the manager-owned listener, so the
session and X server survive and clients reconnect with backoff.

`dominux-dm.service` is a **system** unit rendered by `dominux dm install` and
written to `/etc/systemd/system`. It runs the greeter on `/dev/tty1` and is
linked as `display-manager.service`. `dominux dm enable` records the
**resolved** previous manager and its unit path in `/var/lib/dominux/dm.json`,
then `dominux dm disable`/`restore` puts the old unit, alias and
`systemctl get-default` target back. `dominux install --manager` performs the
same install and switch after installing the tree, and `--bootsplash` enables
the server splash (`/etc/dominux.json`, clearing `-nosplash` from the DM state)
plus a GRUB quiet drop-in; both need root, support `--dry-run`, and are
idempotent (`--now` starts the manager immediately, `dm restore --now` rolls
the switch back). The graphical greeter is the only login screen: it lists
human accounts, offers the `dominux`/`minimal`/`bare` session chooser (`TAB`
user, `LEFT`/`RIGHT` session), has no `ESC` console action, and the DM fails
with an error instead of falling back to a console picker unless `--tui` is
explicitly requested. See [`../docs/CLI.md`](../docs/CLI.md) and
[`../docs/BUNDLES.md`](../docs/BUNDLES.md).

## PAM service

The greeter authenticates with `rt:auth` under the service name `dominux`, so
that name needs a file at `/etc/pam.d/dominux`. The canonical fallback template
is [`pam.d/dominux`](./pam.d/dominux), an explicit stack:

```pam
#%PAM-1.0
auth       required   pam_unix.so nullok
account    required   pam_unix.so
password   required   pam_unix.so obscure sha512
session    required   pam_unix.so
session    optional   pam_systemd.so
session    optional   pam_gnome_keyring.so auto_start
```

`dominux install` and `dominux dm install` generate the installed file
**inline** instead of copying `@include` lines: `read_pam_service` reads the
host's `common-auth`/`common-account`/`common-password`/`common-session` (under
the system root), strips comments, expands every `@include`/`include`, and
falls back to the template for a missing type or when the host has no
`common-*` files. The result is one self-contained `/etc/pam.d/dominux` with no
`@include`, so `pam_unix`, `pam_faillock` and `pam_systemd` follow the
distribution's policy on Debian and RHEL/Fedora alike.

`dominux install` writes the file when it runs as root (or under `--root`) and
prints a warning instead of skipping silently when it does not. `dominux dm
install` writes it together with the unit, using the same system root. The
graphical greeter authenticates and the session process opens the PAM session,
so `pam_systemd` registers the session against the session's own pid. Only the
explicit `--tui` console picker keeps the `su -l` handoff when PAM is
unavailable.

`%h` is the invoking user's home. `DOMINUX_ROOT` points at the `current` version
so an update only changes what the next service start sees; a running session is
never overwritten.

## Roll your own

```sh
mkdir -p ~/.config/systemd/user
cp systemd/*.service systemd/*.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now dominux.service
systemctl --user enable --now dominux-update.timer
```

## Convenient commands

```sh
dominux service install            # write + enable, do not start
dominux service install --now      # write + enable + start
dominux service status
dominux service log                # journalctl -u dominux.service -f
dominux service uninstall
```

The session reads `~/.config/dominux/session.json`; see the `session` section of
the tools README. Defaults are `display: 1`, `noauth: true`, `nested: false`,
`headless: false`, `refresh: null`, `wm: "i3"`, `apps: []`, `serverArgs: []`.
