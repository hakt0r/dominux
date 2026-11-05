# tools

`dominux` is the launcher, installer and session control surface. It is plain
ESM on the jsrex runtime and reaches the system only through `rt:process`,
`rt:io` and `rt:service`.

## Entry

`tools/dominux.js` parses `args()`, then dispatches:

| verb | module |
| --- | --- |
| `ui` (default on a TTY) | `tui/launcher.js` |
| `session` | `cli/session.js` |
| `dm` | `cli/dm.js` |
| `bundle` | `cli/bundle.js` |
| `install` | `cli/install.js` |
| `update`, `verify` | `cli/update.js` |
| `service` | `cli/service.js` |
| `doctor` | `cli/doctor.js` |
| `version`, `help` | built in |

Every module exports:

```js
export const run = async (argv, flags) => exitCode
```

`argv` is the positional tail (already parsed); `flags` is the flag object from
`cli/args.js` (`--dry-run` becomes `flags.dryRun`). `run` may print and returns
0, 1 or 2. `update.js` also exports `verify(argv, flags)`.

TUI modules may import the pure helpers from command modules (for example
`update.check()` and `doctor.checks()`); command modules must not import the TUI.

## Shared modules

- `cli/paths.js` — `PREFIX`, `SHARE`, `SERVER_ENTRY`, `CONFIG_DIR`, `STATE_DIR`,
  `CACHE_DIR`, `DATA_DIR`, `RUNTIME_DIR`, `VERSION`, `LATEST_URL`,
  `read_manifest()`, `self_exe()`, `is_tty()`, `terminal_size()`.
- `cli/exec.js` — `run`, `run_as`, `run_text`, `run_trimmed`, `run_inherit`,
  `run_shell`, `has`, `succeeded`.
- `cli/pam.js` — the `/etc/pam.d/dominux` source path and content reader.
- `cli/args.js` — `parse(argv) -> { flags, positional }`.
- `cli/manifest.js` — release manifest shape and `sha256`/`latest.json` reading.
- `session/components.js` — the component catalog and the pure
  `inherit → system → bundle → missing` resolver.
- `session/profile.js` — editable session profiles under
  `~/.config/dominux/sessions/`.
- `session/plan.js` — profile + resolved components → argv (no I/O).
- `session/pam.js` — open the PAM session in the process that owns it and merge
  `pam_systemd`'s environment.
- `session/assets.js` — PATH, bundle, socket and theme probes; wallpaper cache.
- `session/wallpaper.js` — the generated PPM and setter argv.
- `session/palette.js` — the one CI colour record.
- `dm/manager.js` — systemd display-manager install/switch/restore.
- `dm/greeter.js` — the tty greeter: profile/user choice, `rt:auth` password
  prompt, `su` fallback and the as-user session spawn.
- `dm/xauth.js` — pure Xauthority entry encoding plus the 0600 file writer.

## Layout

A release installs to `~/.local/share/dominux/versions/<version>` with
`bin/`, `lib/libdominux.so.1` and `share/dominux/` (this tree). `current` is a
symlink to the active version; `~/.local/bin/dominux` points at
`current/bin/dominux`.
