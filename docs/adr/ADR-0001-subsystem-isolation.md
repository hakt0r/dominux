# ADR-0001 — Isolated subsystems and the dominux service model

- Status: proposed
- Date: 2026-12-27
- Scope: `tools/session/*`, `src/service/*`, `src/subsystems/*`, `tools/service/*`, `tools/cli/*`, `systemd/*`, `scripts/standalone.js`; binds [`../specs/SUBSYSTEMS.md`](../specs/SUBSYSTEMS.md) and the six feature specs (`DBUS-SERVER`, `AUDIO-SERVER`, `BLUETOOTH`, `TRAY`, `WAYLANDX`, `MULTISEAT-MESH`).

## Context

A session today is one process tree started by `tools/cli/session.js`:

- `tools/session/components.js` resolves eight components (`wm`, `launcher`,
  `terminal`, `wallpaper`, `dbus`, `sound`, `portal`, `secrets`) as
  `inherit → system → bundle → missing`; `tools/session/plan.js` turns them
  into argv; `tools/session/children.js` supervises the result with one flat
  list: `fatal` entries end the session, non-fatal entries with a `respawn`
  callback restart after a fixed backoff (`MAX_RESTARTS = 12`), and teardown is
  `SIGTERM` → 1 s → `SIGKILL`. Readiness is a single path poll
  (`tools/session/wait.js`) for the X socket and the session bus path.
- `src/bar/panel.js` hosts the tray dock, `org.freedesktop.Notifications` and
  `org.kde.StatusNotifierWatcher` inside the primary bar process; `src/dbus` is
  a client (there is no built-in bus). `src/bar/supervise.js` reconciles one
  panel process per RANDR output with its own restart counter and parent-pid
  lease.
- The only service description is a systemd template: `systemd/dominux.service`
  runs `dominux session --service`, `systemd/dominux-update.service` + timer,
  and `tools/dm/units.js` renders `dominux-dm.service`. `tools/cli/service.js`
  renders and installs those three units through `rt:service`.
- A release is one executable (`scripts/standalone.js`, `jsrex compile`).
  `tools/dominux.js` dispatches verbs to `tools/cli/*.js`; only statically
  imported modules are embedded. Behind it sit `rt:service` (systemd unit
  render/control), `rt:systemd` (`$NOTIFY_SOCKET` datagrams plus system-bus
  helpers) and the native shim (`dx_*`: unix streams, `SCM_RIGHTS`, `poll`,
  `dup`; no datagram socket, no `dup3`, no `SO_PEERCRED`).
- The next round adds built-in D-Bus (session and system), a built-in sound
  server, a native Bluetooth stack, a complete tray/notification split,
  waylandX and multiseat/multiuser/mesh — on hosts that may have real systemd
  or none at all (initramfs, minimal rootfs, DM-managed sessions).

## Decision

1. **Services are declarative records, not ad-hoc argv.** A service definition
   is a plain record (name, scope, kind, exec, sockets, dependencies, restart,
   readiness, env, privileges, limits) normalized by `src/service/definition.js`.
   The built-in catalog lives in `tools/service/catalog/*` (compiled in);
   user overrides live in `~/.config/dominux/services.json` and the session
   profile's `services` map. The same record feeds the built-in supervisor,
   the systemd renderer (`tools/service/render.js`) and `dominux subsystem`.
   Schema and semantics: `docs/specs/SUBSYSTEMS.md`.

2. **Resolution gains `builtin` and `disabled`.** Modes are `inherit`,
   `builtin`, `system`, `bundle`, `disabled`, `missing`. Existing component
   defaults keep `system → bundle → missing` (and `inherit` in nested
   sessions); new builtin-capable subsystems (`dbus`, `audio`, `bluetooth`,
   `notify`, `sni`, `mesh`) prefer `builtin` when enabled and fall back to
   `system`. `tools/session/components.js` stays the source of package names
   and external component policy; it is not duplicated.

3. **A built-in supervisor in the session process.** `src/service/supervisor.js`
   replaces `supervise()` in `tools/session/children.js`. It orders the graph
   (`Requires`/`Wants`/`After`/`Before`), starts services, tracks
   `inactive → activating → active → … → failed`, applies per-service
   backoff and a start-limit window, stops in reverse order (`SIGTERM` →
   `stopTimeoutSec` → `SIGKILL`, plus cgroup sweep when a delegated cgroup
   exists), and writes `<runtime>/services.json`. It uses the existing cgroup
   when the session runs under a delegated systemd unit, and never requires
   one. Logs are per-service files; state and logs are specified in the
   `SUBSYSTEMS.md` spec.

4. **One process and one V8 isolate per service.** Every daemon (built-in or
   external) runs as its own child process. Built-in subsystems are
   multi-called from the same single executable:
   `dominux service exec <name>` (in source checkouts:
   `jsrex run tools/dominux.js service exec <name>`). External services run
   their resolved binary with an argv array (never a shell). The worker map in
   `src/subsystems/index.js` is static and imported from `scripts/standalone.js`
   so `jsrex compile` embeds every built-in daemon.

5. **Scopes: `session`, `user`, `system`.** A definition declares its scope;
   the supervisor resolves the runtime/state/log roots per scope and exports
   them in the worker's environment (`DOMINUX_RUNTIME_DIR`,
   `DOMINUX_SERVICE_STATE_DIR`). Session-scoped services share the session
   runtime directory (`<STATE_DIR>/runtime/<session-id>`); user services use
   `$XDG_RUNTIME_DIR/dominux`; system services use `/run/dominux` and
   `/var/lib/dominux`. Workers read the environment and never recompute paths.

6. **Socket activation with an explicit fd contract.** Sockets are declared
   in the definition and created by the manager (or systemd) before the
   service starts; listeners are passed at fd 3..3+N-1 with `LISTEN_FDS` /
   `LISTEN_FDNAMES` (systemd) or `DOMINUX_ACTIVATION=1`,
   `DOMINUX_LISTEN_FDS`, `DOMINUX_LISTEN_NAMES` (built-in supervisor, which
   cannot know the child pid before spawn). `Accept=no` only: the service
   accepts. Workers use the inherited fd and do not bind or unlink the path;
   built-in workers may self-bind when run standalone by tests.

7. **Readiness and status over `$NOTIFY_SOCKET` in both worlds.** The sd_notify
   wire format (`READY=1`, `STATUS=…`, `STOPPING=1`, `WATCHDOG=1`) is used
   under systemd (`Type=notify`) and under the built-in supervisor, which
   binds a per-service unix datagram socket and exports its path as
   `NOTIFY_SOCKET`. External binaries without notify support use `socket`,
   `path` or `dbus-name` probes.

8. **Delegate to real systemd when it is present and owns the unit.** The
   session unit sets `DOMINUX_MANAGED_BY=systemd`; a manual session defaults
   to `auto`. Per service, the manager is chosen once: systemd if the matching
   `dominux-<name>.service` is loaded/enabled and the manager is reachable;
   otherwise the built-in supervisor; a live foreign socket/name is `host` and
   only observed. Systemd units are rendered from the same definitions
   (`dominux-<name>.service` + `.socket`, `PartOf=dominux.service`,
   `WantedBy=dominux-session.target` for session services; system units for
   system scope) and installed only by explicit `dominux subsystem install` /
   `dominux service install`. The built-in supervisor never starts a unit that
   systemd owns, and systemd units are not pulled by `default.target` for
   session services.

9. **Control plane.** The built-in supervisor exposes a JSON-lines control
   socket (`<runtime>/service.sock`, mode 0600, `SO_PEERCRED` same-uid check)
   and, when a session bus exists, the D-Bus interface
   `org.dominux.ServiceManager` at `/org/dominux/ServiceManager`
   (`ListUnits`, `GetUnit`, `StartUnit`, `StopUnit`, `RestartUnit`, `Reload`,
   signals `UnitStateChanged`, `UnitFailed`). `dominux subsystem list|status|
   plan|start|stop|restart|log|enable|disable|install|uninstall` routes to
   D-Bus, the control socket, `systemctl`, or `services.json` in that order.
   `dominux service` keeps its current meaning (the session and update units)
   and gains the internal `exec` worker verb.

10. **Privileges follow the scope.** Session/user services run as the user,
    with no capabilities. System services run via systemd `User=`/`Group=`/
    `AmbientCapabilities=`/`CapabilityBoundingSet=` or, under a root
    coordinator without systemd, via `setpriv` for the same declarations.
    Devices are declared (`devices`, `groups`, `capabilities`) for `doctor` and
    hints. `SO_PEERCRED` authorizes the control socket and the built-in system
    bus; no filesystem-only trust for the system bus.

### Non-goals (explicit)

- No per-service user/mount/PID/network namespaces, no seccomp-bpf, no
  Landlock, no custom LSM policy in this round.
- No `setcap` on the main `dominux` binary; capabilities live in unit/manifest
  declarations and are applied per system service.
- No `org.freedesktop.systemd1.Manager` compatibility layer and therefore no
  `systemctl` against the built-in supervisor.
- No `Accept=yes` socket activation (one V8 process per connection).
- No journald reimplementation or binary log format: plain per-service files
  under the built-in supervisor, stdout/journal under systemd.
- No systemd unit parser: definitions are dominux-native records; systemd
  units are rendered output only.
- Wayland remains in-server (`src/wayland/*`, `libdominux-wl.so.1`), modelled
  as an `inproc` catalog entry; multiseat is per-seat session instances, not a
  daemon.

## Consequences

- Subsystems are isolated by process: a crash, leak or restart of D-Bus, audio,
  Bluetooth, notifications or SNI no longer takes the bar or the session down;
  each gets its own log file, exit history and backoff.
- Hosts with systemd get real per-subsystem units, socket activation,
  `systemctl --user` control, cgroups and capability handling; hosts without
  systemd get the same graph and contracts from the built-in supervisor.
- One definition renders two worlds; adding a subsystem is a catalog record +
  a worker implementation, not new session-runner branches.
- Existing external components keep working unchanged (`dbus-daemon`,
  `pipewire`/`pulseaudio`, `xdg-desktop-portal`, `gnome-keyring`); switching a
  profile to `builtin` is explicit per service.
- Costs: a small native-shim extension (datagram socket, `dup3`, `SO_PEERCRED`)
  and two extension points in `rt:process`-adjacent code; session-scoped
  templated systemd units (`@.service`/`@.socket`) are more moving parts than
  plain user units; every new built-in must be reachable from
  `scripts/standalone.js`; per-service log files replace one session log.
- Forbidden: ad-hoc spawning of daemons from `src/bar` or other services
  outside the supervisor/catalog; fixing a subsystem crash by adding a flag to
  `children.js`; hard-coding runtime paths in a worker instead of reading the
  exported environment; starting a service whose socket is already owned.

## Alternatives considered

- **systemd-only (render units, keep no built-in supervisor).** Rejected: the
  initramfs stage and the DM's `su`/console paths have no systemd user manager,
  and tiny rootfs hosts have no systemd at all. The session must still run on
  them.
- **One supervisor process with all subsystems in-process (modules in one V8
  isolate).** Rejected: no crash isolation, one leak/crash takes the desktop
  down, and the round's whole point is isolated features.
- **Full systemd semantics in a built-in manager (unit grammar, transactions,
  systemctl-compatible D-Bus).** Rejected: large compatibility surface with no
  payoff; the fields needed are small and dominux-native. `systemctl` stays
  bound to real systemd.
- **Extend `children.js` with more flags (restart caps, readiness, deps,
  sockets).** Rejected: turns a 200-line helper into a god-file and still
  lacks a declarative catalog for rendering units.
- **Kernel sandboxing per service (namespaces, seccomp, Landlock).** Rejected
  for this round: breaks X/D-Bus/DRM/dmabuf/V8 JIT and external binaries;
  process + privilege isolation and explicit device declarations are the
  pragmatic boundary.
- **Require every service to bind its own sockets (no activation).** Rejected:
  loses systemd socket activation and makes on-demand start and stale-socket
  ownership impossible to coordinate; the fd contract is small.
- **Service-manager as its own daemon from day one.** Rejected for M0: the
  session runner is already the process that owns PAM, the X server and the
  lock; splitting supervision into a separate manager process is a later
  refactor if ever needed (the control object is already separable).

## References

- Spec: [`../specs/SUBSYSTEMS.md`](../specs/SUBSYSTEMS.md)
- Feature specs: [`../specs/DBUS-SERVER.md`](../specs/DBUS-SERVER.md),
  [`../specs/AUDIO-SERVER.md`](../specs/AUDIO-SERVER.md),
  [`../specs/BLUETOOTH.md`](../specs/BLUETOOTH.md),
  [`../specs/TRAY.md`](../specs/TRAY.md),
  [`../specs/WAYLANDX.md`](../specs/WAYLANDX.md),
  [`../specs/MULTISEAT-MESH.md`](../specs/MULTISEAT-MESH.md)
- Current code: `tools/cli/session.js`, `tools/session/{plan,components,children,env,profile,probe,runtime,wait,attach}.js`,
  `tools/cli/service.js`, `tools/dm/units.js`, `src/bar/{supervise,panel}.js`,
  `src/dbus/*`, `scripts/standalone.js`, `systemd/*`, `native/dominux_shim.c`.
- Existing docs: [`../ARCHITECTURE.md`](../ARCHITECTURE.md),
  [`../BUNDLES.md`](../BUNDLES.md), [`../CLI.md`](../CLI.md),
  [`../RELEASE.md`](../RELEASE.md), [`../DBUS.md`](../DBUS.md).
- Runtime primitives: `js/rt/service.js`, `js/rt/systemd.js`, `js/rt/process.js`
  (jsrex); sd_notify / `LISTEN_FDS` conventions from systemd (`sd_notify(3)`,
  `sd_listen_fds(3)`).
