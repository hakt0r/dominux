# systemd units

These files are the canonical copies. `dominux service install` renders the same
units with the real install prefix and writes them under
`~/.config/systemd/user` (or `/etc/systemd/system` with `--scope=system`).

| unit | scope | purpose |
| --- | --- | --- |
| `dominux.service` | user | runs `dominux session --service`; restarts on failure |
| `dominux-update.service` | user | one-shot `dominux update` |
| `dominux-update.timer` | user | daily trigger with a 6h randomized delay |

`dominux-dm.service` is a **system** unit written directly by
`dominux dm install`/`enable` to `/etc/systemd/system`. It runs the greeter on
`/dev/tty1` and is linked as `display-manager.service`; the previous manager is
recorded in `/var/lib/dominux/dm.json` so `dominux dm disable` can restore it.
See [`../docs/BUNDLES.md`](../docs/BUNDLES.md).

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
