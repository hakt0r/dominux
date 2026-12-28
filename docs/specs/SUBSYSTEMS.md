# SUBSYSTEMS — the dominux service model

- Status: proposed
- Date: 2026-12-27
- Consumes: [`../adr/ADR-0001-subsystem-isolation.md`](../adr/ADR-0001-subsystem-isolation.md)
- Binds: `tools/session/*`, `src/service/*`, `src/subsystems/*`, `tools/service/*`, `tools/cli/*`, `systemd/*`, `scripts/standalone.js`
- Consumed by: `DBUS-SERVER`, `AUDIO-SERVER`, `BLUETOOTH`, `TRAY`, `WAYLANDX`, `MULTISEAT-MESH`

This spec fixes the contracts every subsystem in the round runs under. The six
feature specs implement workers, protocols and UIs inside these contracts; they
do not invent their own process launch, socket paths, readiness, logging or
systemd integration.

---

## 1. Current state

- `tools/cli/session.js` (561 lines) launches the X server, waits for its
  socket, starts `dbus-daemon`/sound daemons through `daemon_commands()` in
  `tools/session/plan.js`, then runs `supervise()` from
  `tools/session/children.js` over a flat `entries` list (`fatal` → session
  ends, `respawn` → restart, fixed backoff `2000 ms * attempts` capped at
  8 s, `MAX_RESTARTS = 12`, `SIGTERM` → 1 s → `SIGKILL`).
- `tools/session/components.js` resolves `wm`, `launcher`, `terminal`,
  `wallpaper`, `dbus`, `sound`, `portal`, `secrets` as
  `inherit → system → bundle → missing`. `profile.js` stores editable session
  profiles; `env.js` builds the sanitized child environment; `runtime.js`
  defines `<STATE_DIR>/runtime/<profile>-<display>`; `wait.js` is a path poll.
- Logs: one `~/.local/state/dominux/dominux.log` (rotated to `.1` at session
  start); children inherit stdio. No per-service logs, no readiness protocol.
- `src/bar/panel.js` hosts the XEmbed dock, `org.freedesktop.Notifications`
  and `org.kde.StatusNotifierWatcher`; `src/dbus` is a client only; there is no
  built-in bus, sound server or Bluetooth stack.
- `systemd/dominux.service` runs `dominux session --service`;
  `tools/cli/service.js` renders `dominux.service`, `dominux-update.service`,
  `dominux-update.timer` via `rt:service`; `tools/dm/units.js` renders
  `dominux-dm.service` (system, `tty1`).
- Release is one executable: `scripts/standalone.js` imports every CLI module
  and `src/main.js`; `tools/dominux.js` dispatches verbs in `COMMANDS`.
- Available runtime primitives: `rt:service` (render/install service units),
  `rt:systemd` (`$NOTIFY_SOCKET` datagrams, system-bus helpers), `rt:process`
  (`Command`, `uid`/`gid` via `setpriv`, stdio modes), native shim `dx_*`
  (unix streams, `SCM_RIGHTS`, `poll`, `dup`).
- Missing primitives this spec adds to the shim: unix **datagram** socket
  (`dx_socket_dgram_unix`), `dx_dup3`, `dx_peer_cred` (`SO_PEERCRED`).

---

## 2. Normative contracts for feature specs

1. **Every daemon is a catalog service** in `tools/service/catalog/*` with a
   definition conforming to §3, and is started only by the manager (built-in
   supervisor or systemd). Feature code never spawns a subsystem daemon itself
   (no `new Command(...).spawn()` in `src/bar`, `src/server` or library code).
2. **Built-in workers are multi-called:** the manager runs
   `dominux service exec <name>` (source checkout:
   `jsrex run <share>/tools/dominux.js service exec <name>`). The worker map in
   `src/subsystems/index.js` statically imports every built-in worker and is
   imported by `src/service/worker.js` and `scripts/standalone.js`.
3. **One process, one V8 isolate per service.** A worker installs SIGTERM/SIGINT
   handlers, reports readiness over `$NOTIFY_SOCKET`, exits `0` on clean stop
   and nonzero on failure. No worker daemonizes.
4. **Sockets come from the manager** (or systemd): listeners are passed at
   fd 3..3+N-1. A worker must use the inherited fd and must not bind or unlink
   the path. Built-in workers may self-bind declared sockets only when run
   standalone by tests (no activation env, `DOMINUX_RUNTIME_DIR` set).
   - `audio` listens on its inherited `pulse` socket (and `pipewire`) fd and
     may self-bind only in standalone/test mode.
5. **Paths come from the environment,** never recomputed from a formula:
   `DOMINUX_RUNTIME_DIR` (scope runtime root), `DOMINUX_SERVICE_STATE_DIR`
   (service state dir), `NOTIFY_SOCKET`, activation fd env. Declared socket
   paths are relative to `DOMINUX_RUNTIME_DIR` unless absolute.
6. **Scopes are `session`, `user`, `system`.** Session services belong to one
   display session and die with it. User services may outlive a session if
   systemd owns them. System services are machine-wide (root/caps); a non-root
   coordinator reports them as unavailable with a hint, never silently starts
   them.
7. **Readiness is sd_notify-compatible** (`READY=1`, `STATUS=…`, `STOPPING=1`,
   `WATCHDOG=1`). A worker that cannot become ready exits nonzero; the
   supervisor marks `failed` with reason `readiness-timeout` after
   `readyTimeoutSec`.
8. **`tray` is not one process.** Per the `TRAY` spec, `notify` and `sni` are
   two session services (D-Bus name owners); the XEmbed dock and the strip
   remain in the bar process. The `TRAY` spec defines the split and the bar
   client; this spec fixes their service records.
9. **`wayland` is in-server/inproc.** It is a catalog entry with
   `kind: 'inproc'`; no worker, no unit. It is shown in `dominux subsystem` as
   `in-server`, and is active iff the server started with Wayland enabled
   (`--wayland` / session config) and `libdominux-wl.so.1` resolved.
10. **Multiseat is session-per-seat, not a daemon.** Seat assignment, device
    routing and extra cursors live in the server; each seat runs its own
    session coordinator instance (session id includes seat/display). `mesh` is
    the only new multiuser-related service (a per-user agent).
11. **External services keep their existing behaviour** via the catalog:
    `dbus-daemon`, `pipewire` + `wireplumber` + `pipewire-pulse`,
    `pulseaudio`, `xdg-desktop-portal`, `gnome-keyring-daemon`/kwalletd,
    `i3`/other WM, host tools. Switching to `builtin` is explicit per profile.
12. **No manager daemon of its own.** The built-in supervisor runs inside the
    session coordinator; user/system scope services are delegated to real
    systemd when present (§10). The built-in supervisor is never a long-lived
    per-user daemon.

---

## 3. Service definition schema

Definitions are plain records, frozen in code (`tools/service/catalog/*`),
overridable by JSON (`~/.config/dominux/services.json` for user scope,
`/etc/dominux/services/*.json` for system, and the session profile's
`services` map). `src/service/definition.js` normalizes and validates;
errors are values (`{ ok: false, errors: [{ field, message }] }`).

### 3.1 Fields

| Field | Type / default | Meaning |
| --- | --- | --- |
| `name` | string, required, `^[a-z][a-z0-9-]*$` | unique within a scope; unit name `dominux-<name>` |
| `description` | string, default `name` | human text |
| `scope` | `session` \| `user` \| `system`, required | lifecycle and path root (§7) |
| `kind` | `daemon` \| `oneshot` \| `session` \| `inproc`, default `daemon` | `session`: fatal service whose exit ends the coordinator (server, wm); `inproc`: status-only (wayland, waylandX) |
| `provides` | string[], default `[]` | tags used by dependencies/resolution (`dbus`, `pulse`, `pipewire`, `bluez`, `notify`, `sni`, `wayland`) |
| `exec` | `{ builtin: '<worker>' }` or `{ binary: '<name-or-path>', args: string[] }`; null for `inproc` | builtin requires a key in `src/subsystems/index.js`; binary resolved via §4 |
| `component` | string or null | legacy component id for package mapping/bundle (`tools/session/components.js`) |
| `inherit` | `nested` \| `host` \| `never`, default `nested` | when `inherit` resolution is allowed (§4) |
| `prefer` | `builtin` \| `system` \| `bundle`, default per catalog | tie-break after `inherit` resolution |
| `requires` | string[], default `[]` | hard deps by service name or `provides` tag; failure propagates |
| `wants` | string[], default `[]` | best-effort deps; failure does not propagate |
| `after` / `before` | string[], default `[]` | ordering only |
| `conflicts` | string[], default `[]` | cannot be active together |
| `sockets` | socket[] (§3.2), default `[]` | listeners; implies a socket unit |
| `ready` | `notify` \| `socket` \| `path:<p>` \| `dbus-name:<n>` \| `immediate`, default `notify` for builtins, `socket` if sockets and no notify, else `immediate` for oneshots | readiness probe |
| `readyName` | string or null | D-Bus name for `dbus-name` (`notify` reads it from the worker; probe needs no worker env) |
| `readyBus` | `session` \| `system`, default `session` | bus for `dbus-name` |
| `readyTimeoutSec` | number, default 30 | activating → failed after this |
| `restart` | `no` \| `on-failure` \| `always`, default `on-failure` (daemons), `no` (oneshots/session) | restart policy |
| `restartSec` | number, default 1 | base delay when no `backoff` |
| `backoff` | `{ initialMs = 500, factor = 2, maxMs = 8000 }` | delay = `min(initialMs * factor^(attempt-1), maxMs)` |
| `startLimit` | `{ count = 5, intervalSec = 10 }` | ≥ count starts inside interval → `failed` with reason `start-limit-hit` |
| `stableSec` | number, default 60 | uptime that resets the start-limit counter |
| `stopTimeoutSec` | number, default 5 | SIGTERM → SIGKILL grace |
| `killSignal` | string, default `SIGTERM` | first stop signal |
| `watchdogSec` | number, default 0 (off) | worker sends `WATCHDOG=1` every ≤ `watchdogSec/2`; supervisor fails after 2 intervals |
| `env` | record<string,string>, default `{}` | env values; the only expansion is `{runtime}` → `DOMINUX_RUNTIME_DIR` and `{state}` → `DOMINUX_SERVICE_STATE_DIR` (also in `runtimeDir`/`stateDir`) |
| `envFile` | string[], default `[]` | systemd `EnvironmentFile=` only; supervisor reads key=value lines (no shell) |
| `runtimeDir` | string or null, default `services/<name>` | relative to scope runtime root or absolute; created 0700; exported nowhere (workers derive from `DOMINUX_RUNTIME_DIR`) |
| `stateDir` | string or null, default `<name>` | relative to scope state root or absolute; exported as `DOMINUX_SERVICE_STATE_DIR`; created 0700 |
| `user`, `group`, `groups` | string or null/[], default null/`[]` | privilege drop; system scope only (session/user scopes reject them) |
| `capabilities` | string[], default `[]` | `CAP_[A-Z0-9_]+`; system scope only |
| `devices` | string[], default `[]` | declared device paths for `doctor`/hints (e.g. `/dev/snd`, `/sys/class/bluetooth`, `/dev/uhid`) |
| `cgroup` | `{ slice, memoryMax, memoryHigh, tasksMax, cpuWeight }`, all optional | systemd `Slice=`/`MemoryMax=`/…; builtin supervisor best-effort via `src/service/cgroup.js` |
| `log` | `auto` \| `journal` \| `file`, default `auto` | `auto`: journal under systemd, file under supervisor |
| `health` | `{ kind: 'socket'|'dbus-name'|'path', path?, name?, bus? }` or null | active probe for status/doctor |
| `fatal` | boolean, default false | session scope only: exit ends the session coordinator |
| `enabledBy` | string[], default `[]` | profile names that enable it by default (`dominux`, `minimal`, …) |
| `traceable` | boolean, default false | internal: appears in `dominux subsystem list` even if disabled |

Validation rejects: unknown scope/kind/ready/restart values, `..` in relative
socket/runtime/state paths, duplicate socket names/paths in a service,
`accept: true` (not supported), capabilities or `user`/`group` on session/user
scope, dependency on an unknown name/tag (reported by `plan.js` as an error
value, not a throw), and non-matching predefined fields are ignored with a
warning.

### 3.2 Socket record

| Field | Default | Rule |
| --- | --- | --- |
| `name` | required | `^[a-z][a-z0-9-]*$`, unique per service; `LISTEN_FDNAMES` entry |
| `path` | required | relative to `DOMINUX_RUNTIME_DIR` unless absolute; no `..` |
| `mode` | `0o600` | octal; system bus uses `0o666` |
| `accept` | `false` | `true` is a validation error (non-goal) |
| `activation` | `eager` | `eager`: service started at graph start with the fd; `on-demand`: supervisor creates the listener and starts the service on first connection |
| `type` | `unix-stream` | only unix stream sockets in this round |

### 3.3 Example records

Catalog definitions are `.js` modules exporting frozen records; the JSON below
is the override form (same shape, all omitted fields take defaults).

`dbus` (session bus):

```json
{
  "name": "dbus",
  "description": "dominux session bus",
  "scope": "session",
  "kind": "daemon",
  "provides": ["dbus"],
  "component": "dbus",
  "exec": { "builtin": "dbus" },
  "inherit": "nested",
  "prefer": "builtin",
  "sockets": [{ "name": "bus", "path": "bus", "mode": 384, "activation": "eager" }],
  "ready": "notify",
  "restart": "on-failure",
  "backoff": { "initialMs": 500, "factor": 2, "maxMs": 8000 },
  "startLimit": { "count": 5, "intervalSec": 10 },
  "health": { "kind": "socket", "path": "bus" },
  "enabledBy": ["dominux"]
}
```

`audio` (built-in sound server; external `pipewire`/`pipewire-pulse`/
`wireplumber` and `pulseaudio` remain separate catalog entries selected by
resolution):

```json
{
  "name": "audio",
  "description": "dominux sound server (PulseAudio/PipeWire compatible)",
  "scope": "session",
  "kind": "daemon",
  "provides": ["pulse", "pipewire"],
  "component": "sound",
  "exec": { "builtin": "audio" },
  "inherit": "nested",
  "prefer": "builtin",
  "wants": ["dbus"],
  "after": ["dbus"],
  "sockets": [
    { "name": "pulse", "path": "pulse/native", "mode": 384, "activation": "eager" },
    { "name": "pipewire", "path": "pipewire-0", "mode": 384, "activation": "eager" }
  ],
  "ready": "notify",
  "groups": ["audio"],
  "devices": ["/dev/snd"],
  "cgroup": { "tasksMax": 256, "memoryHigh": "512M" },
  "env": { "PULSE_RUNTIME_PATH": "{runtime}/pulse", "PIPEWIRE_RUNTIME_DIR": "{runtime}" },
  "health": { "kind": "socket", "path": "pulse/native" },
  "enabledBy": ["dominux"]
}
```

(`{runtime}` expands to `DOMINUX_RUNTIME_DIR`; the supervisor also exports
`PULSE_SERVER`, `PIPEWIRE_REMOTE` and `PIPEWIRE_RUNTIME_DIR` to *clients* from
the resolved socket paths; the audio worker reads `DOMINUX_RUNTIME_DIR`.)

`bluetooth` (system scope):

```json
{
  "name": "bluetooth",
  "description": "dominux Bluetooth stack (HCI/L2CAP, org.bluez compatible)",
  "scope": "system",
  "kind": "daemon",
  "provides": ["bluez"],
  "exec": { "builtin": "bluetooth" },
  "inherit": "host",
  "prefer": "builtin",
  "requires": ["dbus-system"],
  "after": ["dbus-system"],
  "capabilities": ["CAP_NET_ADMIN", "CAP_NET_RAW", "CAP_NET_BIND_SERVICE"],
  "user": "root",
  "runtimeDir": "bluetooth",
  "stateDir": "/var/lib/dominux/bluetooth",
  "ready": "dbus-name",
  "readyName": "org.bluez",
  "readyBus": "system",
  "restart": "on-failure",
  "restartSec": 2,
  "startLimit": { "count": 3, "intervalSec": 30 },
  "devices": ["/sys/class/bluetooth", "/dev/uhid"],
  "health": { "kind": "dbus-name", "name": "org.bluez", "bus": "system" },
  "enabledBy": []
}
```

`notify` and `sni` (session services from the `TRAY` spec):

```json
{
  "name": "notify",
  "description": "freedesktop notification service",
  "scope": "session",
  "kind": "daemon",
  "provides": ["notify"],
  "exec": { "builtin": "notify" },
  "inherit": "host",
  "prefer": "builtin",
  "wants": ["dbus"],
  "requires": ["server"],
  "after": ["dbus", "server"],
  "sockets": [{ "name": "control", "path": "notify/control", "mode": 384, "activation": "eager" }],
  "ready": "dbus-name",
  "readyName": "org.freedesktop.Notifications",
  "readyBus": "session",
  "restart": "on-failure",
  "health": { "kind": "socket", "path": "notify/control" },
  "enabledBy": ["dominux"]
}
```

```json
{
  "name": "sni",
  "description": "StatusNotifierWatcher",
  "scope": "session",
  "kind": "daemon",
  "provides": ["sni"],
  "exec": { "builtin": "sni" },
  "inherit": "host",
  "prefer": "builtin",
  "wants": ["dbus"],
  "after": ["dbus"],
  "sockets": [{ "name": "control", "path": "sni/control", "mode": 384, "activation": "eager" }],
  "ready": "dbus-name",
  "readyName": "org.kde.StatusNotifierWatcher",
  "readyBus": "session",
  "restart": "on-failure",
  "health": { "kind": "socket", "path": "sni/control" },
  "enabledBy": ["dominux"]
}
```

The `control` sockets are the worker→client IPC defined by the `TRAY`
spec. Bars read `DOMINUX_NOTIFY_CONTROL` / `DOMINUX_SNI_CONTROL` (else default
`<runtime>/notify/control`, `<runtime>/sni/control`). The `notify` worker loads
`libdominux-popup.so.1` lazily for toasts; without it the service still owns
the name and queues notifications, with no toast UI.

`mesh` (per-user agent; skeleton from this spec):

```json
{
  "name": "mesh",
  "description": "dominux mesh agent",
  "scope": "user",
  "kind": "daemon",
  "provides": ["mesh"],
  "exec": { "builtin": "mesh" },
  "inherit": "never",
  "prefer": "builtin",
  "wants": ["dbus"],
  "after": ["dbus"],
  "sockets": [{ "name": "control", "path": "mesh/control", "mode": 384 }],
  "ready": "notify",
  "runtimeDir": "mesh",
  "stateDir": "mesh",
  "restart": "on-failure",
  "startLimit": { "count": 3, "intervalSec": 30 },
  "health": { "kind": "socket", "path": "mesh/control" },
  "enabledBy": []
}
```

`wayland` (inproc, no worker):

```json
{
  "name": "wayland",
  "description": "waylandX host (in-server)",
  "scope": "session",
  "kind": "inproc",
  "provides": ["wayland"],
  "exec": null,
  "inherit": "never",
  "ready": "immediate",
  "restart": "no",
  "enabledBy": ["dominux"]
}
```

External component examples:

```json
{
  "name": "portal",
  "description": "xdg-desktop-portal",
  "scope": "session",
  "kind": "daemon",
  "component": "portal",
  "exec": { "binary": "xdg-desktop-portal", "args": [] },
  "inherit": "nested",
  "prefer": "system",
  "wants": ["dbus"],
  "after": ["dbus"],
  "ready": "dbus-name",
  "readyName": "org.freedesktop.portal.Desktop",
  "readyBus": "session",
  "restart": "on-failure",
  "enabledBy": ["dominux"]
}
```

```json
{
  "name": "wm",
  "description": "window manager (profile)",
  "scope": "session",
  "kind": "session",
  "component": "wm",
  "exec": { "binary": "i3", "args": ["-c", "<generated>"] },
  "inherit": "never",
  "prefer": "system",
  "requires": ["server"],
  "after": ["server", "dbus"],
  "ready": "immediate",
  "restart": "no",
  "fatal": true,
  "enabledBy": ["dominux", "minimal"]
}
```

`exec` for `wm`, `launcher`, `bar`, `apps`, `theme` commands is resolved by
`tools/session/plan.js` (profile inputs), then placed into the same service
records; the catalog holds the static shape, the session fills `exec.binary`
and `exec.args`.

---

## 4. Resolution

Modes:

| Mode | Meaning | Started? |
| --- | --- | --- |
| `inherit` | host already provides the contract (env/socket/bus name) | no; client env points at host |
| `builtin` | dominux worker (`exec.builtin`) | yes, by manager |
| `system` | external binary on `PATH`/absolute path | yes, by manager |
| `bundle` | drop-in under `share/dominux/contrib/bundle/<component>/<binary>` | yes, by manager |
| `disabled` | explicitly off (`"off"`/`false`) or not enabled for the profile | no |
| `missing` | nothing provides it | no; reported by `plan`/`doctor` |

Algorithm (`tools/service/resolve.js`, pure; probe context from
`tools/session/probe.js`):

1. Explicit user choice in profile `services[<name>]` or
   `~/.config/dominux/services.json` (`"builtin"|"system"|"bundle"|"inherit"|"off"`)
   and CLI `--inherit`/`--builtin`/`--system`/`--bundle` override. `off` →
   `disabled`.
2. `inherit` allowed by definition (`inherit: nested` requires nested session;
   `inherit: host` applies in any session) **and** host contract alive:
   - env (`DBUS_SESSION_BUS_ADDRESS`, `PIPEWIRE_REMOTE`, `PULSE_SERVER`) or
     socket presence in the host runtime (`bus`, `pipewire-0`, `pulse/native`);
   - D-Bus well-known name already owned on the relevant bus (`org.bluez` on
     system bus, `org.freedesktop.Notifications`, `org.kde.StatusNotifierWatcher`
     on session bus);
   - socket path already owned and live (connectable) for absolute sockets.
   → `inherit` (record `host: <which>`).
3. Otherwise apply `prefer` (`builtin` → `system` → `bundle` → `missing`;
   `system` → `bundle` → `missing`; `bundle` → `system` → `missing`). A
   `builtin` entry is available iff its worker key is in
   `src/subsystems/index.js`; a `system` entry is available iff the binary is
   in the probe's `binaries`/`paths`; a `bundle` entry iff the probe found the
   drop-in.
4. `enabledBy`/profile model: a service not enabled by the active profile is
   `disabled` even if resolvable; `--plan` shows both resolved mode and
   enabled state.

Default policy per service:

| Service | Order (after explicit override) | Notes |
| --- | --- | --- |
| `dbus` | inherit(nested) → builtin → system → bundle → missing | builtin requires the bus daemon; until it lands profiles that need portals/keyring may force `system` |
| `dbus-system` | inherit(host: `/run/dbus/system_bus_socket` live) → builtin → system → missing | system scope; only installed/started when explicitly enabled or no host bus |
| `audio` | inherit(nested) → builtin → system (`pipewire`+`wireplumber`+`pipewire-pulse`, else `pulseaudio`) → bundle → missing | external `pipewire` expands to `audio-session`/`audio-pulse` helpers |
| `bluetooth` | inherit(host: `org.bluez` on system bus) → builtin → system (`bluetoothd`) → missing | system scope; default disabled |
| `notify` | inherit(host: `org.freedesktop.Notifications` owned) → builtin → disabled | session |
| `sni` | inherit(host: `org.kde.StatusNotifierWatcher` owned) → builtin → disabled | session |
| `portal` | inherit(nested) → system → bundle → missing | `xdg-desktop-portal` is bus-activated; worker start only when bus has no activation |
| `secrets` | inherit(nested + inherited bus) → system → bundle → missing | `gnome-keyring-daemon`/`kwalletd` |
| `mesh` | builtin → disabled | user scope; default disabled |
| `wayland` | inproc when server enabled Wayland else disabled | `status` only |
| `wm`, `launcher`, `terminal`, `wallpaper` | system → bundle → missing | legacy components unchanged |
| `server` | always builtin (this binary / `dominux-server`) | session bootstrap |

`tools/session/components.js` remains the source of the external binary names,
absolute paths, `inheritEnv`, `inheritSockets` and distro package names. The
resolver consumes the same probe context (`binaries`, `paths`, `bundle`,
`sockets`, `env`, `nested`, `inheritedBus`, `prefer`).

---

## 5. Worker contract

### 5.1 argv and entry

- Manager invocation: `[exe, 'service', 'exec', name]` for the compiled binary;
  source checkout: `[jsrex, 'run', <share>/tools/dominux.js, 'service', 'exec', name]`.
  `tools/dominux.js` must dispatch `service` → `tools/cli/service.js`, which
  routes `exec` to `src/service/worker.js`.
- `dominux service exec` with no name or an unknown name prints one line to
  stderr and exits `2`.
- Built-in implementation map: `src/subsystems/index.js` exports
  `WORKERS = Object.freeze({ dbus: run_dbus, audio: run_audio, bluetooth: run_bluetooth, notify: run_notify, sni: run_sni, mesh: run_mesh })`.
  Each `run_<name>(ctx)` returns a promise resolving when the worker should
  exit; `ctx` = `{ env, runtime, state, log, listen(name), ready(), status(text), stopping(), watchdog(), signal }`.
- **Static import requirement:** `src/service/worker.js` imports
  `WORKERS`; `scripts/standalone.js` statically imports
  `src/service/worker.js` (directly or via `tools/cli/service.js`). A catalog
  `exec.builtin` key that is not in `WORKERS` fails validation and
  `tests/service-catalog.test.js`.
- Workers are spawned with argv arrays (no shell). `cwd` is the service state
  dir unless the definition sets one (not in this round).

### 5.2 Environment

| Variable | When | Value / rule |
| --- | --- | --- |
| `DOMINUX_SERVICE` | always | service `name` |
| `DOMINUX_SCOPE` | always | `session` \| `user` \| `system` |
| `DOMINUX_RUNTIME_DIR` | always | absolute scope runtime root (§7); created by manager 0700 |
| `DOMINUX_SERVICE_STATE_DIR` | always | absolute service state dir (§7); created by manager 0700 |
| `NOTIFY_SOCKET` | `ready: notify` or `watchdogSec > 0` | absolute path of the datagram socket (`<runtime>/notify/<name>.sock` under supervisor; systemd's value under systemd) |
| `LISTEN_FDS` / `LISTEN_FDNAMES` | under systemd with a `.socket` unit | systemd contract; `LISTEN_PID` is the worker pid |
| `DOMINUX_ACTIVATION` | supervisor starts with listeners | `"1"` |
| `DOMINUX_LISTEN_FDS` | same | count N |
| `DOMINUX_LISTEN_NAMES` | same | colon-separated socket names in fd order |
| `DOMINUX_SESSION_ID` | session scope | session id (`<profile>-<display>`, or set by unit template `%i`) |
| `DOMINUX_MANAGED_BY` | inherited | `systemd` \| `session` \| `auto` |
| `DOMINUX_ROOT` | inherited when set | versioned install root (for `layout.js` resolution) |
| `DISPLAY`, `I3SOCK` | session services | as built by `tools/session/env.js` |
| `DBUS_SESSION_BUS_ADDRESS` | session services when session bus is owned/inherited | `unix:path=<runtime>/bus` when owned |
| `PULSE_SERVER`, `PIPEWIRE_REMOTE`, `PIPEWIRE_RUNTIME_DIR` | session services when audio is owned | `unix:<runtime>/pulse/native`, `<runtime>/pipewire-0`, `<runtime>` |
| `PATH`, `HOME`, `USER`, `LOGNAME`, `XDG_RUNTIME_DIR` | always | sanitized session values (nested keeps host `XDG_RUNTIME_DIR`) |
| `LD_LIBRARY_PATH`, `DOMINUX_SHIM` | when native shim is used | same as bar/server env (`layout.js` `lib_dir()`) |
| `definition.env` | always | values with `{runtime}`/`{state}` expanded; override the base env for that service |

Workers and feature code read these variables; they never compute runtime or
state paths from `HOME`/`STATE_DIR` themselves. `env` is passed with
`clearEnv: false` (inherits process env only as a base); the supervisor sets
explicit values for every row it lists.

### 5.3 Readiness, status, watchdog

`$NOTIFY_SOCKET` messages are newline-separated `KEY=VALUE` (send with
`rt:systemd.notify()`):

- `READY=1` — once, when the service is fully initialized: all sockets/state
  open, the protocol handshake path works, it is ready to accept work.
  Supervisor: `activating → active`.
- `STATUS=<text>` — at most one line; stored in the unit record, shown by
  `dominux subsystem status`. Must not contain newlines.
- `STOPPING=1` — when graceful shutdown begins.
- `WATCHDOG=1` — every `watchdogSec/2` ms when `watchdogSec > 0`; missing two
  intervals → supervisor marks `failed` reason `watchdog-timeout` and stops
  the worker (systemd handles the same under `WatchdogSec=`).
- `MAINPID=<pid>` — optional; the supervisor and systemd already track the
  main pid. Ignored by the builtin supervisor.

For `ready: socket` the supervisor transitions to `active` once all declared
sockets exist and a service process is running; for `ready: path:<p>` when the
path exists; for `ready: dbus-name:<n>` also when a bus query reports the name
owned; `immediate` transitions after a successful spawn. Readiness timeouts:
`readyTimeoutSec` (default 30) → `failed` reason `readiness-timeout`, stop with
SIGTERM→SIGKILL.

### 5.4 Exit codes and signals

| Exit | Meaning | Restart policy |
| --- | --- | --- |
| `0` | clean stop (SIGTERM/SIGINT handled) or successful `oneshot` | not a failure |
| `1` | runtime failure | restarts under `on-failure`/`always` |
| `2` | configuration/usage error (bad env, missing file) | restarts count toward `startLimit`; message in log |
| `75` | temporary failure (e.g. device busy), same as `1` | restarts; does not bypass `startLimit` |
| signal | report `exitSignal`; crash (SIGSEGV/SIGABRT) | restarts under `on-failure`/`always` |

Signals: a worker installs `SIGTERM` and `SIGINT` via `rt:os.onSignal` +
`rt:signals.effect`. On the first one it sends `STOPPING=1`, stops accepting,
closes listeners, flushes state, disposes watchers and exits `0` within
`stopTimeoutSec`; the supervisor then sends `SIGKILL` and records signal
`SIGKILL` if the worker missed the deadline. `SIGHUP` is ignored unless the
service defines a reload (not in this round). Workers never install handlers
for `SIGKILL`, `SIGSTOP` or fatal signals.

### 5.5 Standalone mode (tests)

A built-in worker run without activation env and with `DOMINUX_RUNTIME_DIR`
set (or `DOMINUX_STANDALONE=1`) may bind its declared sockets itself (unlink
stale socket at the same path, bind, chmod) and serve without a supervisor.
This exists for `tests/service-*.test.js` and `jsrex test` fixtures; feature
specs may rely on it (`audio` standalone: binds `pulse/native` and
`pipewire-0`; under a manager it must use the inherited fds). A worker in
standalone mode ignores `NOTIFY_SOCKET` absence and logs to stderr.

---

## 6. Socket activation contract

1. **Order and names.** For a definition's `sockets` array of length N:
   fd `3+i` is socket `i`, `LISTEN_FDNAMES`/`DOMINUX_LISTEN_NAMES` is
   `name0:name1:…` in the same order. Names are unique per service.
2. **Parsing (`src/service/activation.js`):**
   - if `LISTEN_PID` is present and equals `process pid` (from `args`/`/proc/self/stat`),
     use `LISTEN_FDS` + `LISTEN_FDNAMES` (systemd semantics); else
   - if `DOMINUX_ACTIVATION === '1'`, use `DOMINUX_LISTEN_FDS` +
     `DOMINUX_LISTEN_NAMES`; else no activation fds.
   - The worker looks up its declared sockets by name; a missing declared
     socket when activation env is present is an initialization error (exit 2).
3. **Who binds.** The manager binds before starting the worker:
   - systemd: `.socket` unit with `ListenStream=`, `SocketMode=`,
     `DirectoryMode=0700`, `RemoveOnStop=yes`; `Accept=no` (default).
   - builtin supervisor: `dx_socket_unix()` → `dx_bind_unix(fd, path, mode)`
     → `dx_listen(fd, backlog=64)`; then `dx_dup3(fd, 3 + i)` and the original
     fd closed. `rt:process` inherits non-CLOEXEC fd 3..3+N-1; the supervisor
     verifies no other non-CLOEXEC fd exists before spawning.
   - `activation: eager` starts the worker at graph start with the fds;
     `on-demand` creates only the listener and starts the worker on the first
     readable event (supervisor polls listener fds via `dx_poll`) or when
     another service requires it.
4. **Worker must not bind/unlink** a socket it received on fd 3+i. It accepts
   connections itself (single-process server) and closes the listener on
   graceful stop. `Accept=yes` is rejected by validation.
5. **Paths.** Relative `path` resolves to `${DOMINUX_RUNTIME_DIR}/${path}`
   (e.g. `bus`, `pulse/native`, `pipewire-0`, `mesh/control`). Absolute paths
   are used as written (e.g. `/run/dbus/system_bus_socket`, `/run/dominux/...`).
   Parent directories are created by the manager (0700 unless the path is
   shared, then 0755), sockets get `mode` (default 0600; `0666` only for the
   system bus and only with `SO_PEERCRED` policy).
6. **Stale sockets** (builtin supervisor, before bind):
   - if path exists and is **not** a socket (`S_ISSOCK` false) → error
     `socket-path-occupied`, service `failed`; never unlink a regular file or
     directory;
   - if path exists and `connect()` succeeds → a live owner exists → do not
     start; mark `host`/`external` (this is the double-manage guard) and probe
     readiness instead;
   - if path exists and `connect()` fails with `ECONNREFUSED` → stale socket:
     unlink and bind;
   - `EACCES`/`EPERM` → error `socket-permission`, failed with hint (system
     bus/bluetooth needs root).
   - On stop the manager unlinks sockets it created (systemd:
     `RemoveOnStop=yes`).
7. **Scopes and roots.** Session: under `DOMINUX_RUNTIME_DIR`
   (`<STATE_DIR>/runtime/<session-id>`, or `%t/dominux/sessions/%i` under a
   systemd session template unit). User: `$XDG_RUNTIME_DIR/dominux`
   (fallback `/run/user/<uid>/dominux`). System: `/run/dominux` except the
   D-Bus system bus path `/run/dbus/system_bus_socket`.
8. **Client environment.** After the graph resolves, the coordinator exports
   the client-facing env from the resolved sockets (same names as today):
   `DBUS_SESSION_BUS_ADDRESS=unix:path=<runtime>/bus`,
   `PULSE_SERVER=unix:<runtime>/pulse/native`,
   `PIPEWIRE_REMOTE=<runtime>/pipewire-0`,
   `PIPEWIRE_RUNTIME_DIR=<runtime>` (or host values for `inherit`).

---

## 7. Paths, state, logs

### 7.1 Roots

| Scope | Runtime root (`DOMINUX_RUNTIME_DIR`) | State root | Log root |
| --- | --- | --- | --- |
| `session` | `<STATE_DIR>/runtime/<session-id>` (created 0700, recreated at session start); systemd template may set `%t/dominux/sessions/%i` | `<STATE_DIR>/service/<session-id>` | `<STATE_DIR>/logs/<session-id>` |
| `user` | `$XDG_RUNTIME_DIR/dominux` (fallback `/run/user/<uid>/dominux`), 0700 | `<STATE_DIR>` | `<STATE_DIR>/logs` |
| `system` | `/run/dominux` (0755, subdirs 0700) | `/var/lib/dominux` | `/var/log/dominux` |

`STATE_DIR` = `~/.local/state/dominux` (existing `tools/cli/paths.js`).
`session-id` = `<profile>-<display>` today (e.g. `dominux-1`); multiseat
extends it per seat (`<profile>-<seat>-<display>`) without changing the rules.

Per-service:
- private runtime: `${DOMINUX_RUNTIME_DIR}/${runtimeDir ?? 'services/<name>'}`,
  created 0700 by the manager; deleted when the service stops cleanly and on
  session recreation (unless the definition sets `runtimeDir` to a shared path
  such as `bluetooth` under `/run/dominux`).
- `DOMINUX_SERVICE_STATE_DIR` = `${stateRoot}/${stateDir ?? '<name>'}` (absolute
  `stateDir` used as written), created 0700, **not** wiped on restart.
- log file (file mode) = `${logRoot}/<name>.log`.

Under systemd, `%t` is the user's `$XDG_RUNTIME_DIR`, `RuntimeDirectory=` /
`StateDirectory=` map to `runtimeDir`/`stateDir` when rendered (system units
use `/run/dominux/<name>` / `/var/lib/dominux/<name>`); `log` defaults to
`journal`.

### 7.2 `services.json`

Written atomically (`writeFile` temp + `rename`) by the supervisor to
`<runtime root>/services.json` after every state transition; mode 0600; not
present when no supervisor runs (systemd-managed sessions query systemd, or
the CLI reads systemd state directly). Shape:

```json
{
  "version": 1,
  "session": "dominux-1",
  "manager": "session",
  "updatedAt": "2026-12-27T00:00:00.000Z",
  "units": {
    "dbus": {
      "name": "dbus", "description": "dominux session bus",
      "scope": "session", "manager": "session",
      "active": "active", "sub": "running",
      "pid": 4321, "mainPid": 4321,
      "since": 1798329600,
      "readyAt": 1798329600,
      "exitCode": null, "exitSignal": null,
      "restarts": 0, "lastError": null,
      "ready": true, "healthy": true,
      "sockets": ["bus"], "unitPath": null
    }
  }
}
```

`active` values: `inactive`, `activating`, `active`, `deactivating`,
`failed`. `lastError` is one of `spawn-failed`, `exit-code`, `signal`,
`start-limit-hit`, `readiness-timeout`, `watchdog-timeout`,
`dependency-failed`, `socket-path-occupied`, `socket-permission`,
`permission-denied`, `config-invalid`. Timestamps in `services.json` are Unix
seconds; the D-Bus `Since` property is microseconds (`t`).

### 7.3 Logging

- **File mode** (builtin supervisor; default for non-systemd): stdout and
  stderr of each service are pumped line-by-line to
  `${logRoot}/<name>.log` using the existing `pump()` retry semantics (timeout
  is not EOF). Existing coordinator lines stay in `dominux.log`; a service
  failure also writes one line to `dominux.log` (`dominux: <name> exited
  (code=… signal=…)`).
- **Line format**: reuse `src/log.js` render:
  `<ISO-8601> <LEVEL> <service>: <message>` optionally followed by ` {json}`.
  With `DOMINUX_LOG_JSON=1` the supervisor writes JSON lines
  `{"ts":"…","level":"info","service":"dbus","msg":"…","fields":{…}}`.
  Raw service output is written verbatim (prefix not injected if the line is
  already structured); the coordinator's own lines use the text form.
- **Rotation**: at service start, if the file is larger than 1 MiB, rename it
  to `<name>.log.1` (overwrite old archive) and start a new file. One archive
  is kept. Rotation happens before the worker is spawned; workers hold no log
  handle.
- **Journal mode** (systemd units): `StandardOutput=journal`,
  `StandardError=journal`, `SyslogIdentifier=dominux-<name>`; no file is
  written; `dominux subsystem log <name>` runs
  `journalctl [--user] -u dominux-<name>.service -n N -f`.
- `dominux subsystem log <name> [-f] [-n N]` reads the file path for a
  session/user/system service according to the active scope and tails it;
  with `-f` it follows (`tail -n N -f` via `rt:process` or a polling reader).
- **Health**: `status` reports `healthy` from the last probe (`health` field):
  `socket` (stat exists; connect is opt-in and never used for
  `activation: on-demand`), `dbus-name` (bus query), `path` (exists).
  Unknown/no probe → `healthy: null`. `dominux doctor` runs active probes.

---

## 8. Control plane

### 8.1 CLI

`dominux subsystem <verb>` — `tools/cli/subsystem.js`, registered in
`tools/dominux.js` (`COMMANDS.subsystem`) and `tools/cli/help.js`.

| Verb | Behaviour | Exit |
| --- | --- | --- |
| `list [--json]` | catalog entries + resolved mode + enabled + active state + manager + scope | 0 |
| `status [name…] [--json]` | `GetUnit` records; no name = all enabled | 0; 1 if a named unit unknown |
| `plan [--json]` | pure start plan: ordered names, deps, resolved mode, manager, sockets | 0; 2 on plan error/cycle |
| `start\|stop\|restart <name…>` | route by manager: systemd → `systemctl [--user] <verb> dominux-<name>.service`; session supervisor → control socket/D-Bus; host/inproc → error `not-managable` | 0/1 |
| `log <name> [-f] [-n N]` | file tail or journalctl per §7.3 | 0/1 |
| `enable\|disable <name…>` | write `services.json`/profile; systemd also `systemctl enable/disable`; `--scope=system` via sudo | 0/1 |
| `install\|uninstall [--scope=user\|system] [--now] [--dry-run]` | render/write/enable/remove units for enabled services | 0/1 |
| `doctor` | same rows as `dominux doctor` service section | 0/1 |

Resolution order for read verbs: control socket/D-Bus of the running session
(or per-user supervisor) → `systemctl show` for systemd-managed units →
`<runtime>/services.json` → catalog-only `inactive`. Mutating verbs require a
live manager; otherwise print the hint and exit 1 (`start a session or install
the systemd units: dominux subsystem install`).

`dominux service` keeps `install/uninstall/enable/disable/start/stop/restart/
status/log/list` for the session unit; `install` also installs units for
enabled subsystem services when `--subsystems` is passed (or by default for
systemd scope; see §10); `exec <name>` is the worker entry and is not listed
as a normal verb.

### 8.2 Control socket (JSON-lines)

- Path: `<runtime root>/service.sock` (session/user/system), created by the
  supervisor, mode 0600, parent dir 0700. Stale socket handling as §6.6.
- Auth: on accept `dx_peer_cred(fd)`; allow if `uid == supervisor uid`
  (session/user) or `uid == 0` (system); otherwise close without reply.
- Framing: UTF-8, one JSON object per line, max line 64 KiB, `\n` terminated;
  multiple requests per connection, responses in request order.
- Request: `{"id": <integer>, "op": "list"|"status"|"start"|"stop"|"restart"|"reload", "name": "<service>", "scope"?: "user"|"system"}`.
  `name` required for `status/start/stop/restart`, ignored for `list/reload`.
- Response: `{"id": <int>, "ok": true, "result": ...}` or
  `{"id": <int>, "ok": false, "error": {"code": "...", "message": "..."}}`.
- Results: `list` → array of unit records (§7.2 shape);
  `status` → one unit record; `start|stop|restart` → unit record after the
  action settles (or immediately with `"accepted": true` when async? — this
  round waits up to 30 s then returns the record); `reload` → `{}` (re-reads
  config, no restart of running units unless their definition changed and
  they are stopped).
- Error codes: `invalid-request`, `unknown-op`, `unknown-unit`,
  `not-managable`, `not-running`, `permission-denied`, `failed`, `timeout`.

Example:

```json
{"id":1,"op":"status","name":"audio"}
{"id":1,"ok":true,"result":{"name":"audio","active":"active","sub":"running","pid":4410,"manager":"session","restarts":0}}
```

### 8.3 D-Bus API

Interface `org.dominux.ServiceManager`, object `/org/dominux/ServiceManager`,
owned on the session bus by the session supervisor (and on the system bus by
a root manager for system scope when present). The built-in or external bus
routes inbound calls; `src/dbus` handles the client/server wire.

| Member | Signature | Reply / behaviour |
| --- | --- | --- |
| `ListUnits` | `→ as` | every known unit name |
| `GetUnit` | `s → a{sv}` | properties: `Name` s, `Description` s, `Scope` s, `Manager` s (`systemd\|session\|host\|in-server`), `ActiveState` s, `SubState` s, `MainPID` u, `ExitCode` i, `ExitSignal` s, `Restarts` u, `Since` t (microseconds), `Ready` b, `Healthy` b (omitted when unknown), `Sockets` as, `UnitPath` s |
| `StartUnit` | `s → ()` | starts; errors below |
| `StopUnit` | `s → ()` | stops (dependents first) |
| `RestartUnit` | `s → ()` | stop then start |
| `Reload` | `→ ()` | re-read overrides/definitions |
| `UnitStateChanged` | signal `ssss` | name, old state, new state, reason |
| `UnitFailed` | signal `ssi` | name, reason, exit code |

Errors: `org.dominux.Error.UnknownUnit`, `.NotManagable`, `.Failed`,
`.PermissionDenied`, `.Timeout`, `.InvalidArgs`.
No `org.freedesktop.systemd1.Manager` compatibility interface. D-Bus is a
front end over the same `Control` object as §8.2; the built-in supervisor
exposes whichever exists (control socket always; D-Bus once the session bus
is up).

---

## 9. Supervisor mechanics (`src/service/supervisor.js`)

- **Input**: resolved definitions (`plan` output: `order`, `units`), scope,
  roots/env, logger, injectable spawn/kill/clock/timer for tests.
- **Ordering**: topological sort over `requires ∪ wants ∪ after ∪ before`
  edges; an edge `X requires Y`, `X after Y` orders Y before X. Definitions in
  catalog order break ties. Socket units precede their service. A cycle in
  `requires`/`after`/`before` is a plan error (value), never a throw; the
  session refuses to start with a clear message.
- **Start transaction**: for each unit in order: resolve deps; if a
  `requires` dep failed → mark `failed` reason `dependency-failed` (do not
  spawn); if a `wants` dep failed → continue; create sockets (eager) or
  listeners (on-demand); spawn; await readiness per `ready` (notify via
  `$NOTIFY_SOCKET` datagram; socket/path/dbus-name probes use injectable
  probes); mark `active`; broadcast `UnitStateChanged` and write
  `services.json`.
- **Restart**: on exit, if policy says restart and not stopped intentionally:
  increment `restarts`, record exit, check `startLimit` sliding window
  (`count` starts in `intervalSec`) → `failed` `start-limit-hit`; else delay
  by backoff then spawn again. `stableSec` of active uptime resets the
  counter. A `failed` unit is not retried until explicit `start`/`restart` or
  `reload` with a changed definition.
- **Stop**: reverse order of the plan for the affected closure (`requires`
  dependents first, `wants` only if asked); send SIGTERM, wait
  `stopTimeoutSec`, SIGKILL; wait for exit; unlink owned sockets; if a
  delegated cgroup exists, move/sweep members (`src/service/cgroup.js`);
  mark `inactive` with exit info. `fatal` session unit exit ends the session
  coordinator (existing `supervise` semantics; the coordinator stops the rest
  and returns the exit code).
- **Session teardown**: on coordinator SIGTERM/SIGINT or `--stop`, stop
  services in reverse order, then server/wm; the DM `--attach` path passes
  `sweep: false` (never kills DM's cgroup members) as today.
- **Attach/DM**: the attached session owns no server; its service graph starts
  at `dbus`/services and ends with `wm`; the server entry is marked
  `external`.
- **Host/inproc**: `manager: 'host'` units get no pid and no lifecycle; only
  probes/status. `in-server` units report from coordinator state.
- **State events**: every transition calls `notify(record)` which updates
  `services.json`, emits control socket events? (no push in JSON-lines; D-Bus
  signals only), and writes one coordinator log line on `failed`.

---

## 10. Manager delegation and systemd units

### 10.1 Decision (once per service at session start)

| Condition (evaluated in order) | `manager` | Lifecycle |
| --- | --- | --- |
| definition `kind: 'inproc'` | `in-server` | none; status from coordinator/server |
| resolved mode `inherit` or live foreign socket/name detected | `host` | none; observe/probe only |
| `DOMINUX_MANAGED_BY === 'session'` | `session` | built-in supervisor |
| `DOMINUX_MANAGED_BY === 'systemd'` | `systemd` if the matching unit is loaded, else `session` | systemd or builtin |
| `DOMINUX_MANAGED_BY === 'auto'` (default) and scope `session`/`user` and the user manager is reachable (`systemctl --user is-system-running` ∈ running/starting/degraded/initializing) and `dominux-<name>.service` is loaded and enabled/not-disabled | `systemd` | systemd (start via `systemctl --user`; observe `is-active`/socket) |
| same for scope `system` with the system manager reachable and unit loaded/enabled | `systemd` | systemd (system) |
| scope `system` without systemd: coordinator uid 0 | `session` (builtin) with `setpriv`/caps | builtin |
| scope `system` without systemd and non-root | disabled | reason `needs-system-manager` / hint |
| otherwise (unit missing, `--builtin`, no systemd) | `session` | builtin supervisor |

- The session unit rendered by `tools/service/render.js` sets
  `Environment=DOMINUX_MANAGED_BY=systemd`; a manual `dominux session` sets
  `auto` (or `session` with `--no-systemd`/`--manager=session`).
- **Double-manage avoidance**: before starting a `session`-managed unit whose
  sockets are declared, attempt to connect to an existing listener; if live,
  switch to `host` and do not spawn (§6.6). Under `systemd` management the
  builtin supervisor never spawns the process. Systemd units for session
  services use `PartOf=dominux.service` and are **not** pulled by
  `default.target` (only `WantedBy=dominux-session.target`), so they only run
  when the target/session starts them.
- When systemd owns a service, the coordinator does not export readiness
  expectations to the worker; it queries `systemctl --user is-active` /
  `show -p MainPID,ExecMainStatus` and the declared socket/path/name. The
  systemd unit's `Environment=DOMINUX_MANAGED_BY=systemd` tells the worker it
  is under systemd (its `NOTIFY_SOCKET` belongs to systemd).

### 10.2 Rendered units

`tools/service/render.js` builds systemd unit text from the normalized
definition (reusing `rt:service` where its fields cover the line; small local
extensions for `CapabilityBoundingSet`, `Slice`, `Delegate`, `PartOf`,
`Conflicts`, `StateDirectory`, `RuntimeDirectory`, `StartLimit*`,
`ConditionPathExists`, `WatchdogSec`, `Sockets` naming). Unit naming:
- user scope: `dominux-<name>.service`, `dominux-<name>.socket` in
  `~/.config/systemd/user`;
- system scope: same names in `/etc/systemd/system`;
- session-scoped units that must be per-display may use templates
  `dominux-<name>@.service`/`.socket` with `%i` = session id,
  `Environment=DOMINUX_SESSION_ID=%i`,
  `Environment=DOMINUX_RUNTIME_DIR=%t/dominux/sessions/%i`; the coordinator
  starts the instance with `systemctl --user start dominux-<name>@<id>.socket`.
  Default for `dbus`/`audio`/`notify`/`sni` is plain user units until
  multiseat requires instances (see §15).
- `dominux-session.target` (user) `Wants=` the enabled `.socket`/`.service`
  units; `dominux.service` (user) has `Type=notify`,
  `Environment=DOMINUX_MANAGED_BY=systemd`, `Delegate=yes`,
  `Wants=dominux-session.target`, existing `EnvironmentFile` and
  `Restart=on-failure`, `RestartSec=6s`.
- `dominux-dm.service` (system) stays in `tools/dm/units.js`; it may add
  `After=dominux-dbus-system.service` when that unit is installed.

Field mapping (definition → unit):

| Definition | `.service` / `.socket` |
| --- | --- |
| `exec.builtin` | `ExecStart=<root>/current/bin/dominux service exec <worker>` |
| `exec.binary` | `ExecStart=<binary> <args…>` (quoted argv) |
| `restart`/`restartSec` | `Restart=no\|on-failure\|always`, `RestartSec=` |
| `startLimit` | `StartLimitIntervalSec=`, `StartLimitBurst=` |
| `stopTimeoutSec`/`killSignal` | `TimeoutStopSec=`, `KillSignal=` |
| `ready: notify` / `watchdogSec` | `Type=notify`, `NotifyAccess=main` (+ `WatchdogSec=`) |
| `ready: simple/immediate/socket` | `Type=simple` |
| `requires`/`wants`/`after`/`before`/`conflicts` | unit deps (by `dominux-<dep>.service` or `provides` resolution) |
| `sockets` | `.socket`: `ListenStream=<resolved>`, `SocketMode=`, `DirectoryMode=0700`, `RemoveOnStop=yes`, `Accept=no`; service gets `Requires=`/`After=` the socket |
| `env`/`envFile` | `Environment="K=V"` / `EnvironmentFile=` |
| `user`/`group`/`groups` | `User=`, `Group=`, `SupplementaryGroups=` |
| `capabilities` | `AmbientCapabilities=`, `CapabilityBoundingSet=` |
| `runtimeDir`/`stateDir` (system) | `RuntimeDirectory=dominux/<name>`, `StateDirectory=dominux/<name>` |
| `cgroup.slice` | `Slice=dominux.slice` (user) / `dominux-system.slice` (system) |
| `cgroup.memoryMax/memoryHigh/tasksMax/cpuWeight` | `MemoryMax=`, `MemoryHigh=`, `TasksMax=`, `CPUWeight=` |
| `log` | `StandardOutput=journal` (default) / `file` unsupported under systemd (documented as journal unless overridden) |

Canonical copies/templates live in `systemd/` for reference and are rendered
with real install paths by `tools/service/install.js`; `dominux subsystem
install` writes only enabled services and runs `systemctl daemon-reload` +
`enable`; `--dry-run` prints every command (same conventions as
`tools/cli/service.js`/`tools/dm/manager.js`, using `sudo install` for system
scope).

---

## 11. Privileges and devices

| Service | Scope | User/groups | Caps | Devices / files | Socket / bus policy |
| --- | --- | --- | --- | --- | --- |
| `dbus` | session | user | none | runtime `<session>/bus` | 0600 in 0700 dir; same-uid only |
| `dbus-system` | system | `root` | none | `/run/dbus/system_bus_socket` (or `/run/dominux`) | socket 0666, authorized by `SO_PEERCRED`; policy `/etc/dominux/bus.d/*.json` (default: bus methods allow all local users; owning `org.bluez`/system names root only; calls allowed, deny unknown) |
| `audio` | session | user, supplementary `audio` if present | none | `/dev/snd/*` (logind uaccess or `audio` group); optional `LimitRTPRIO`/`LimitMEMLOCK` | `pulse/native`, `pipewire-0` 0600 |
| `bluetooth` | system | `root` (or dedicated system user with caps) | `CAP_NET_ADMIN`, `CAP_NET_RAW`, `CAP_NET_BIND_SERVICE` | `/sys/class/bluetooth`, `/dev/uhid` (HID), optional `/dev/vhci` (tests/rig); state `/var/lib/dominux/bluetooth`; owns `org.bluez` on system bus | system bus policy allows calls to `org.bluez`, name owner root; `CAP_NET_BIND_SERVICE` for well-known L2CAP PSMs 1/23/25 |
| `notify` | session | user | none | `DISPLAY` X connection, `libdominux-popup.so.1` loaded lazily (rung e; absent → name/queue still work, no toast UI), control socket `notify/control` 0600 | owns `org.freedesktop.Notifications` on session bus |
| `sni` | session | user | none | control socket `sni/control` 0600, `libdominux-popup.so.1` lazily for menus | owns `org.kde.StatusNotifierWatcher` on session bus |
| `mesh` | user | user | none | `~/.config/dominux/mesh.json`, state `STATE_DIR/mesh` | control socket `mesh/control` 0600; peer sockets authenticated by token (`rt:token`/shared secret), trust policy in config; no root ports |
| `portal`/`secrets` | session | user | none | external binaries | session bus names; bus activation preferred |
| `wayland` | inproc | server user | none | `$XDG_RUNTIME_DIR/dominux-<display>-wayland` (existing) | no service socket; server-owned |

Rules:
- `session`/`user` scope definitions must not set `user`, `group`, `groups`
  or `capabilities` (validation error); the supervisor runs them as the
  coordinator's uid/gid.
- `system` scope under systemd uses the unit fields; under a root builtin
  coordinator spawn uses `setpriv --reuid=<user> --regid=<group>
  --clear-groups --inh-caps=+<caps> --ambient-caps=+<caps>
  --bounding-set=+<caps>` (via `rt:process` `uid`/`gid` plus the `setpriv`
  prefix; `src/service/privileges.js` builds the argv and fails with
  `permission-denied`/`needs-root` when not root or `setpriv` is missing).
- `SO_PEERCRED` (`dx_peer_cred`) is the authority for control sockets and
  system-bus policy; filesystem modes are defense in depth.
- `doctor` checks: `id -u`, capabilities effective, `/dev/snd` readability,
  `/sys/class/bluetooth`, `/dev/uhid`, `audio`/`input`/`video`/`render` group
  membership, runtime/state dir writability, system bus socket owner/mode.

---

## 12. Service catalog, graph, start order

### 12.1 Catalog

| Name | Scope | Kind | Impl (builtin) / external | Deps (`requires`, `wants`, `after`) | Sockets | Ready | Default |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `server` | session | session | this binary (`--server`/`dominux-server`) | — | X11 `/tmp/.X11-unix/X<N>` (DGRAM/STREAM? existing) | path X socket | always enabled |
| `dbus` | session | daemon | builtin `dbus` / `dbus-daemon` | — | `bus` | notify / socket | dominux |
| `dbus-system` | system | daemon | builtin `dbus` (system mode) / `dbus-daemon --system` | — | `/run/dbus/system_bus_socket` | notify / socket | off (explicit) |
| `audio` | session | daemon | builtin `audio` / `pipewire`+`wireplumber`+`pipewire-pulse` or `pulseaudio` | wants/after `dbus` | `pulse/native`, `pipewire-0` | notify / socket | dominux |
| `bluetooth` | system | daemon | builtin `bluetooth` / `bluetoothd` | requires/after `dbus-system` | — (D-Bus on system bus) | dbus-name `org.bluez` (system) | off (explicit) |
| `notify` | session | daemon | builtin `notify` | requires `server`; wants/after `dbus` | `notify/control` | dbus-name `org.freedesktop.Notifications` | dominux |
| `sni` | session | daemon | builtin `sni` | wants/after `dbus` | `sni/control` | dbus-name `org.kde.StatusNotifierWatcher` | dominux |
| `portal` | session | daemon | external `xdg-desktop-portal` | wants/after `dbus` | — | dbus-name `org.freedesktop.portal.Desktop` | dominux |
| `secrets` | session | daemon | external `gnome-keyring-daemon`/`kwalletd` | wants/after `dbus` | — | immediate | dominux |
| `mesh` | user | daemon | builtin `mesh` | wants/after `dbus` | `mesh/control` | notify | off |
| `wayland` | session | inproc | in server (`src/wayland/*`, `libdominux-wl.so.1`) | — | — | immediate | when `--wayland` |
| `wm` | session | session | external (`i3`, …) | requires/after `server`, `dbus` | — | immediate | dominux/minimal |
| `bar` | session | daemon | `dominux bar` | requires/after `server`; after `wm` | — | socket (X) | dominux/minimal |
| `launcher` | session | daemon | resident launcher (bundled) | after `server`, `wm` | — | immediate | when bundled |
| `theme`/`wallpaper`/`dpi` | session | oneshot | `xrdb`/wallpaper setter | after `wm` | — | immediate | profile |
| `apps` | session | oneshot | profile commands | after `wm` | — | immediate | profile |
| `update` | user | oneshot | `dominux update` (systemd timer only) | after network-online | — | immediate | systemd only |

`dbus-system` and `bluetooth` are installed only for `--scope=system` (or
explicit enable); `mesh` only when enabled; `portal`/`secrets` stay external
in this round (the catalog shape lets `DBUS-SERVER` replace the `dbus` and
`dbus-system` implementations later without changing resolution).

### 12.2 Graph and start order

```mermaid
graph TD
  subgraph system
    dbussock[dbus-system.socket] --> dbussvc[dbus-system.service]
    bt[bluetooth.service] -->|Requires/After| dbussvc
  end
  subgraph session
    server[server (X, fatal)] --> wm[wm (fatal)]
    dbus[dbus.socket → dbus.service]
    dbus --> notify[notify]
    dbus --> sni[sni]
    dbus --> portal[portal]
    dbus --> secrets[secrets]
    dbus --> audio[audio]
    dbus --> mesh[mesh (user)]
    server --> notify
    server --> sni
    wm --> bar[bar]
    wm --> oneshots[theme / wallpaper / dpi / apps]
    bar -. subscribes .-> sni
    bar -. providers .-> audio
    audio -. org.bluez on system bus .-> bt
  end
```

Start order (topological; ties catalog order): `server` (X socket ready) →
`dbus` (socket + ready) → `notify`, `sni` (after dbus, after server) → `audio`
(after dbus, sockets ready) → `wm` (after server) → `bar` (after wm, after
notify/sni) → `launcher` → `theme`/`wallpaper`/`dpi` oneshots → `apps` →
`portal`, `secrets` (after dbus; bus-activated or spawned) → `mesh` (user).
System scope: `dbus-system` before `bluetooth`. Cross-scope dependencies are
not ordering edges (system services are discovered via the system bus); the
catalog never declares a `requires` across scopes.

---

## 13. Module / file layout

New runtime code (`src/service/*` must not import `tools/*`; shim calls stay
in `src/backend/*`):

| File | Responsibility |
| --- | --- |
| `src/service/definition.js` | normalize/validate records; default expansion (§3) |
| `src/service/plan.js` | deps/topology, `Requires`/`Wants`/`After`/`Before`, cycle errors (§9) |
| `src/service/settings.js` | scope roots and path resolution/environment expansion (§7) |
| `src/service/state.js` | unit records, `services.json` atomic read/write |
| `src/service/supervisor.js` | state machine, start/stop/restart/backoff/start-limit/readiness |
| `src/service/process.js` | spawn argv, status observation, `stop_child`, tree kill (shared with `src/bar/supervise.js`) |
| `src/service/activation.js` | listener creation/bind/stale handling/fd 3 handoff, `listen_fds()` parse (§5, §6) |
| `src/service/notify.js` | datagram notify socket bind/read, payload encode/decode (#5.3) |
| `src/service/log.js` | per-service file writer, rotation, tail, JSON/line format |
| `src/service/control.js` | JSON-lines control server/client, peercred auth (#8.2) |
| `src/service/health.js` | socket/dbus-name/path probes, injectable |
| `src/service/cgroup.js` | optional cgroup v2 delegated adapter (detect/create/limits/add/sweep) |
| `src/service/privileges.js` | uid/gid/caps checks, `setpriv` argv, hints |
| `src/service/status.js` | aggregate status across control/systemd/state for CLI/doctor |
| `src/service/worker.js` | `service exec <name>` bootstrap: env, signals, listen/ready/status/exit |
| `src/subsystems/index.js` | static `WORKERS` map (imports every builtin worker) |
| `src/subsystems/{dbus,audio,bluetooth,mesh,notify,sni}/` | feature workers (protocols owned by the feature specs) |
| `src/backend/sock.js` | shim wrappers for datagram socket, `dup3`, `peer_cred` (add symbols to `src/backend/shim.js`) |

New tool/CLI code:

| File | Responsibility |
| --- | --- |
| `tools/service/catalog/index.js` + `catalog/{dbus,audio,bluetooth,notify,sni,portal,secrets,mesh,wayland,session}.js` | frozen definitions + `provides` index |
| `tools/service/resolve.js` | six modes + probe context (§4) |
| `tools/service/render.js` | definition → systemd unit text (uses `rt:service` where possible) |
| `tools/service/install.js` | write/enable/disable/uninstall user/system units |
| `tools/service/systemd.js` | availability/state queries, start/stop via systemctl, unit path |
| `tools/service/delegate.js` | pure manager decision table (§10.1) |
| `tools/service/config.js` | read/write `~/.config/dominux/services.json`, profile `services` |
| `tools/service/exec.js` | exe/argv for a service (compiled binary vs `jsrex run`) |
| `tools/cli/subsystem.js` | `dominux subsystem …` (§8.1) |
| `systemd/dominux-dbus.{service,socket}`, `dominux-audio.*`, `dominux-bluetooth.service`, `dominux-dbus-system.*`, `dominux-session.target` | canonical templates (rendered copies in `tools/service/render.js`) |

Refactors (net-negative):

| File | Change |
| --- | --- |
| `tools/session/children.js` | keep `shell_command`, `env_prefix`, `spawn_shell`, `pump`, `kill_quietly`, `describe_status`; delete `supervise`, restart loop, cgroup sweep, `signal_entries`, `settle_*` → `src/service/{supervisor,process,cgroup}.js`. Shrinks to ~100 lines. |
| `tools/session/plan.js` | keep `wm_command`, `terminal_command`, `launcher_command`, `bar_argv`, `theme_commands`, `session_env`, `summarize`; delete `daemon_commands`/`dbus_command`/`sound_commands`/`secrets_command` (catalog + resolve). |
| `tools/session/components.js` | keep `COMPONENTS`, `PACKAGES`, `resolve`/`resolve_all` compatibility and package mapping; new resolver consumes the same catalog/probe. |
| `tools/cli/session.js` | build the service plan (`resolve + plan`) and call `create_supervisor`; drop `start_daemons`/`entries`/`supervise`; keep server bootstrap, PAM, lock, log rotation, attach/DM paths (`sweep: false`). |
| `tools/session/profile.js` | normalize optional `services` map; preserve on write. |
| `tools/cli/service.js` | route `exec` to `src/service/worker.js`; render via `tools/service/render.js`; `install` optionally installs subsystem units. |
| `tools/cli/help.js`, `tools/dominux.js` | register `subsystem`; document `service exec`; update `service` help. |
| `scripts/standalone.js` | static imports: `tools/cli/subsystem.js`, `src/service/worker.js` (and therefore `src/subsystems/index.js`). |
| `native/dominux_shim.{c,h}`, `src/backend/shim.js` | add `dx_socket_dgram_unix`, `dx_dup3`, `dx_peer_cred`; `native/README.md` ABI list. |
| `src/bar/supervise.js` | use `src/service/process.js` `stop_child`/backoff helpers; RANDR reconcile stays. |
| `src/bar/panel.js` | per `TRAY` spec: notifications/SNI move to the two services; XEmbed dock stays. |
| `docs/*` | this spec, ADR-0001, `docs/SUBSYSTEMS.md` reference; update `BUNDLES.md`, `CLI.md`, `RELEASE.md`, `systemd/README.md`, `ARCHITECTURE.md`; new docs for builtin services. |

---

## 14. Milestones and acceptance tests

All tests run with `jsrex test 'projects/dominux/tests/**/*.test.js'` and
`sh scripts/check.sh`. Tests never require systemd, X or a real D-Bus daemon:
probes, spawn, clocks, systemd queries and filesystem roots are injected;
fixtures under `tests/fixtures/service/` are run through `jsrex run` for real
process/signal/socket behaviour.

### M0 — definitions, catalog, plan, render, supervisor, CLI `list`/`status`/`plan`

- `src/service/{definition,plan,settings,state,supervisor,process,log,worker}.js`;
  `tools/service/{catalog/*,resolve,render,exec,config}.js`;
  `tools/cli/subsystem.js` (read verbs); session wired to supervisor for
  daemons/wm/bar/apps; per-service log files + `services.json`;
  `dominux service exec <name>` entry (builtin workers may be stubs that
  report readiness; external commands work through the same records).
- Acceptance tests:
  - `tests/service-definition.test.js` — defaults, error values for bad
    name/scope/kind/cap/path/`accept:true`, scope restrictions for
    user/groups/caps.
  - `tests/service-plan.test.js` — topological order, `After`/`Before`,
    `Requires` failure propagation, `Wants` best-effort, cycles → error,
    implied socket-before-service ordering.
  - `tests/service-catalog.test.js` — every catalog entry normalizes, unique
    names/socket names, every `exec.builtin` key exists in
    `src/subsystems/index.js`, every catalog entry is imported by
    `scripts/standalone.js` (via `src/service/worker.js`), legacy component ids
    map to definitions/packages preserved.
  - `tests/service-render.test.js` — snapshots of `.service`/`.socket` for
    `dbus`, `audio`, `bluetooth` (user/system) and `dbus-system`, env quoting,
    `ExecStart` form, `AmbientCapabilities`, `Slice`, `ListenStream`, `WantedBy`.
  - `tests/service-supervisor.test.js` — fake spawn/clock: order, readiness
    (notify/socket), restart backoff/`start-limit-hit`, fatal session unit ends
    coordinator, reverse stop, SIGTERM→SIGKILL, `--attach` no sweep.
  - `tests/subsystem-cli.test.js` — `list/status/plan --json` from fake
    state catalog; unknown verb exit 2; unknown unit exit 1.
  - `tests/session.test.js` — updated for the new plan/supervisor; existing
    env/profile/components assertions stay.
  - `tests/session-supervisor.integration.test.js` — temp runtime dir, real
    `jsrex run` fixture daemons, state file, per-service logs, restart and
    clean teardown.

### M1 — socket activation, readiness, logs, control socket

- Shim additions (`dx_socket_dgram_unix`, `dx_dup3`, `dx_peer_cred`) +
  `src/backend/sock.js`; `src/service/{activation,notify,control}.js`;
  supervisor binds notify datagrams + listeners, passes fd 3, on-demand
  activation; `dominux subsystem start/stop/restart/log` via control socket;
  rotation/tail.
- Acceptance tests:
  - `tests/service-activation.test.js` — `LISTEN_PID`/systemd vs
    `DOMINUX_ACTIVATION` parsing, fd order/names, missing declared socket →
    exit 2, stale socket algorithm (non-socket refused, live owner → host,
    ECONNREFUSED → rebind).
  - `tests/service-notify.test.js` — `READY=1`/`STATUS`/`STOPPING`/`WATCHDOG`
    parse and state transitions; readiness timeout; watchdog timeout.
  - `tests/service-log.test.js` — rotation over 1 MiB, tail `-n`, text/JSON
    line formats, per-scope paths.
  - `tests/service-control.test.js` — JSON-lines framing, peercred auth,
    unknown op/unit, error codes, fallback when socket absent.
  - `tests/service-activation.integration.test.js` + fixture worker — real
    listener on fd 3, connect/echo, stop unlinks socket; audio standalone
    self-bind variant.

### M2 — scopes, privileges, systemd units, delegation, cgroup, doctor

- `tools/service/{install,systemd,delegate}.js`; `dominux subsystem
  install/uninstall/enable/disable`; unit rendering incl. templates;
  `DOMINUX_MANAGED_BY` detection; `src/service/{cgroup,privileges}.js`;
  session unit updated (`Type=notify`, `Delegate=yes`,
  `Wants=dominux-session.target`); `bluetooth`/`dbus-system` definitions
  valid; `doctor` rows.
- Acceptance tests:
  - `tests/service-delegate.test.js` — full decision table with fake
    env/systemctl/socket probes; active systemd unit → observe only; live
    foreign socket → host; system scope non-root → needs-system-manager;
    `auto` vs explicit markers.
  - `tests/service-render-scopes.test.js` — system/user unit dirs, template
    `@.service`/`@.socket` with `%i`, `PartOf=/WantedBy=` session target,
    capabilities/bounding set, state/runtime dirs, start limits.
  - `tests/service-install.test.js` — fake runner + temp root: writes,
    enables, uninstalls, `--dry-run`, sudo path for system scope (mirrors
    `tests/dm.test.js`).
  - `tests/service-permissions.test.js` — `setpriv` argv, non-root system
    error/hint, validation rejects caps on session scope.
  - `tests/service-cgroup.test.js` — fake fs: delegated detection, limit file
    content, add_pid, sweep, non-delegated → null and supervisor continues.
  - `tests/doctor.test.js` — new rows with fake probes (manager, services,
    sockets, caps/devices).

### M3 — D-Bus API, health, status, events, systemd coordination refinements

- `src/service/manager/` (`org.dominux.ServiceManager` over control object),
  `src/service/health.js`, crash-loop reporting, `dominux subsystem status`
  prefers D-Bus, log routing per manager, boot splash service events optional,
  first built-in worker end-to-end (dbus or audio; other workers land in the
  feature specs behind the same contract).
- Acceptance tests:
  - `tests/service-manager.test.js` — fake bus: `ListUnits`, `GetUnit`
    property map/signatures, `StartUnit`/`StopUnit`/`RestartUnit` errors,
    `UnitStateChanged`/`UnitFailed` emit, authorization.
  - `tests/service-health.test.js` — socket/dbus-name/path probes with
    injected checks, unknown → null.
  - `tests/subsystem-cli.test.js` extensions — D-Bus → control socket →
    systemd → `services.json` fallback, `log` routing.
  - `tests/journal-service.test.js` (optional) — service transitions map to
    boot feed lines without systemd.

Acceptance for every milestone: `sh scripts/check.sh` passes; no change to
existing session profiles/CLI behaviour for hosts that do not enable new
subsystems; compiled release contains `src/subsystems/index.js` workers (a
build/CI test or `dominux service exec --list` check).

---

## 15. Risks, open questions, out of scope

### Risks / open questions

1. **Per-user vs per-session singletons** (`audio`, `dbus`) vs multi-seat.
   Default in this round: session scope for `dbus`/`audio` (preserves
   per-display isolation and current env). Moving `audio` to `user` scope (one
   PipeWire-like server per uid) needs `PIPEWIRE_RUNTIME_DIR`/`PULSE_SERVER`
   pointing at `$XDG_RUNTIME_DIR/dominux` for all sessions of that user and
   deciding tray/notification name ownership when two seats share a user.
   The schema supports both; decide before M2/`MULTISEAT-MESH` relies on it.
   Session-scoped systemd templates (`@.service`/`@.socket`) are the fallback
   for per-display instances.
2. **Socket activation plumbing** depends on `posix_spawn` fd inheritance and
   the absence of other non-CLOEXEC fds in the runtime; verify and, if needed,
   add an explicit fd-mapping option to `rt:process`. The
   `DOMINUX_ACTIVATION`/`DOMINUX_LISTEN_*` extension is required because the
   supervisor cannot know the child pid before spawn (`LISTEN_PID`).
3. **Built-in D-Bus server prerequisites** (activation files for portal/secrets,
   fd passing, peercred policy) are owned by `DBUS-SERVER`; until it lands,
   profiles needing portals/secrets resolve `dbus` to `system` (host
   `dbus-daemon`). The catalog supports both; docs must not claim the built-in
   bus is complete before that spec lands.
4. **Daemonizing externals** (`gnome-keyring-daemon --daemonize`) escape direct
   child tracking without a delegated cgroup; keep them `oneshot`/untracked,
   document, and rely on the session cgroup sweep where available.
5. **Cgroup timing/availability**: moving a pid into its cgroup after spawn is
   racy; without systemd/delegation there are no limits. Limits are best
   effort; tests must not require a cgroup.
6. **Notifications/SNI split** changes bar ownership and popup lifetimes;
   `TRAY` spec owns the client protocol, migration flag and tests. Keep a
   compatibility path while `notify`/`sni` services are introduced.
7. **System scope without systemd** needs root or `setpriv` + capabilities;
   minimal/VM rigs may lack `/sys/class/bluetooth` or `/dev/uhid`. Discovery
   and `doctor` hints must make absence explicit.
8. **Update semantics**: units point at `current/bin/dominux`, so restarted
   services pick a new version while the session runs the old one; verify
   `DOMINUX_ROOT`/embedded assets/`layout.js` for workers after updates.
9. **Compile reachability**: any worker not imported by
   `src/subsystems/index.js` (and that map not imported from
   `scripts/standalone.js`) is dropped by `jsrex compile`; the catalog test is
   the guard.
10. **Health probes** on on-demand sockets must not trigger activation or
    consume connections; use `stat`/bus `NameHasOwner` first.
11. **Naming**: `dominux service` stays the session-unit command; the new
    surface is `dominux subsystem`. `tools/cli/args.js` treats `--service` as
    a boolean flag for `session`, so worker dispatch is positional
    (`service exec`), never a global flag.

### Out of scope

- Kernel sandboxing: namespaces, seccomp-bpf, Landlock, SELinux/AppArmor
  policy.
- `org.freedesktop.systemd1.Manager` compatibility or `systemctl` against the
  built-in supervisor; parsing systemd unit files as input.
- Journald reimplementation, binary log format, log shipping.
- `Accept=yes` per-connection activation for V8 workers.
- Running a long-lived per-user supervisor daemon when systemd is absent
  (services live with the session; user-scope services stop with it).
- GPU/Wayland process isolation (wayland stays inproc this round).
- Device routing, extra cursors and seat assignment (server features,
  `MULTISEAT-MESH`); `mesh` only provides the agent skeleton/catalog entry.
- Replacing logind/polkit/systemd power management.
