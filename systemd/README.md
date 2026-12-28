# systemd units

These files are the canonical copies. `dominux service install` renders the same
units with the real install prefix and writes them under
`~/.config/systemd/user` (or `/etc/systemd/system` with `--scope=system`).

| unit | scope | purpose |
| --- | --- | --- |
| `dominux.service` | user | runs `dominux session --service`; restarts on failure |
| `dominux-session.target` | user | wants the session subsystem sockets (`dominus-dbus.socket`, `dominux-audio.socket`, …) |
| `dominux-dbus.service` + `.socket` | user | built-in session bus (`dominux service exec dbus`), `Type=notify`, fd-activated |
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
`systemctl get-default` target back. See [`../docs/CLI.md`](../docs/CLI.md) and
[`../docs/BUNDLES.md`](../docs/BUNDLES.md).

## PAM service

The greeter authenticates with `rt:auth` under the service name `dominux`, so
that name needs a file at `/etc/pam.d/dominux`. The canonical copy is
[`pam.d/dominux`](./pam.d/dominux):

```pam
#%PAM-1.0
auth      @include common-auth
account   @include common-account
password  @include common-password
session   @include common-session
```

The `common-*` stacks are the distribution's own, so `pam_unix`, `pam_faillock`
(when `pam-auth-update` enabled it), the password policy and `pam_systemd` from
`common-session` apply without dominux duplicating them. Debian ships
`@include`; Linux-PAM treats it like `include`. On a distribution without
`common-*` (RHEL/Fedora) use the local equivalents, for example
`auth include system-auth` and `password include password-auth`.

`dominux install` writes the file to `/etc/pam.d/dominux` when it runs as root
and prints a warning instead of skipping silently when it does not.
`dominux dm install` writes it together with the unit. If PAM is unavailable or
the service file is missing, the greeter keeps the `su -l` handoff, which asks
for the password on the VT. On the PAM path the greeter authenticates and the
session process opens the PAM session, so `pam_systemd` registers the session
against the session's own pid.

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
