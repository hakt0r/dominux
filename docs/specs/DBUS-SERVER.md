# DBUS-SERVER — built-in D-Bus message bus

- Status: proposed
- Date: 2026-12-27
- Consumes: [`../adr/ADR-0001-subsystem-isolation.md`](../adr/ADR-0001-subsystem-isolation.md),
  [`../adr/ADR-0002-vendoring-and-bundling.md`](../adr/ADR-0002-vendoring-and-bundling.md),
  [`../adr/ADR-0003-native-abi-layering.md`](../adr/ADR-0003-native-abi-layering.md),
  [`./SUBSYSTEMS.md`](./SUBSYSTEMS.md), [`./VENDORING.md`](./VENDORING.md)
- Binds: `src/dbus/*`, `src/dbusd/*`, `src/subsystems/dbus/*`, `src/service/worker.js`,
  `src/subsystems/index.js`, `tools/service/catalog/{dbus,dbus-system}.js`,
  `tools/service/resolve.js`, `tools/session/{plan,components}.js`, `tools/cli/session.js`,
  `scripts/standalone.js`, `native/dominux_shim.{c,h}`, `src/backend/{shim,sock,dbusd}.js`
- Consumed by: `TRAY`, `BLUETOOTH`, `AUDIO-SERVER`, `MULTISEAT-MESH`

This spec is the implementation plan for the built-in D-Bus message bus. It
implements the service model fixed by `ADR-0001`/`SUBSYSTEMS.md`; it does not
add a separate supervisor, socket binder or daemon entry point.

---

## 1. Current state

`src/dbus` is a client stack, not a broker:

| File | Current contract | Server consequence |
| --- | --- | --- |
| `src/dbus/address.js` | Parses `unix:path=…`; skips non-unix entries; rejects `abstract`. | Reuse percent decoding; server also needs `abstract=`/`guid=` handling and address publication. |
| `src/dbus/signature.js`, `wire.js`, `codec.js` | Signature parser, alignment, both endiannesses, value/body codec; `h` is a numeric index. | Reuse; harden for untrusted input, nesting, limits and FD-index checks. |
| `src/dbus/message.js` | Header fields, `build_message`, `parse_message`, `message_length`. | Reuse; add header peek/validation, raw-body forwarding, sender injection and size caps. |
| `src/dbus/auth.js` | Client SASL `EXTERNAL` + `BEGIN`. | Only line/hex helpers are reusable; server needs its own SASL state machine. |
| `src/dbus/socket.js` | Client `connect_unix`, send/recv, single-fd poll; FD passing out of scope per `docs/DBUS.md`. | Client-only; server needs inherited listener, accept, `SCM_RIGHTS`, peer credentials and nonblocking queues. |
| `src/dbus/bus.js` | Client serials, pending calls, local match filtering, `pump`, name/property helpers. | Not a broker; match parsing can be extracted, but names, routing, policy and driver stay server-only. |

Consumer contracts the server must preserve:

- `src/notify/service.js` owns `org.freedesktop.Notifications`, answers inbound
  `bus.on({ type: 'method_call', … })` calls, and replies to
  `destination: message.sender` + `replySerial`. The bus must set `sender` on
  inbound calls to the caller’s unique name and route the reply.
- `src/tray/sni/watcher.js` owns `org.kde.StatusNotifierWatcher`, subscribes to
  `NameOwnerChanged` and item signals, and relies on `{ sender: <well-known> }`
  rules. `src/dbus/bus.js`’s local `sender_matches` returns true for any
  well-known rule, relying on the daemon to resolve the name; the broker must
  enforce that rule or SNI items receive unrelated signals.
- `src/tray/bt/agent.js` serves BlueZ agent calls on the caller’s unique name;
  `src/tray/energy/logind.js` calls logind including `Inhibit` (`h` return),
  though the current client does not negotiate or receive FDs.
- `src/tray/net/index.js`, `src/tray/energy/index.js`,
  `src/tray/account/index.js` and `src/tray/bt/index.js` use the **host system
  bus** (`/run/dbus/system_bus_socket`, `/var/run/dbus/system_bus_socket`, or
  `DBUS_SYSTEM_BUS_ADDRESS`). The built-in system bus is opt-in and must not
  hijack a live host socket.
- `src/bar/panel.js` connects once at panel startup and does not reconnect if
  the bus disappears; notify/SNI recovery after a bus restart is a separate
  client-side follow-up (see `TRAY`).

Session launch today:

- `tools/session/components.js` resolves `dbus` as `inherit → system → bundle →
  missing` (`inherit: nested`), with `binaries: ['dbus-daemon']`, `sockets:
  ['bus']`, `inheritEnv: ['DBUS_SESSION_BUS_ADDRESS']`. `component_env` sets
  `DBUS_SESSION_BUS_ADDRESS=unix:path=<runtime>/bus` only for `system`/`bundle`.
- `tools/session/plan.js::dbus_command` starts `dbus-daemon --session --nofork
  --address unix:path=<runtime>/bus` with `waitFor: <runtime>/bus` and
  `supervise: true`.
- `tools/session/runtime.js` uses `<STATE_DIR>/runtime/<profile>-<display>`;
  `tools/session/probe.js` treats an existing bus socket or inherited address
  as the host bus in nested sessions.
- `tools/cli/session.js::start_daemons` treats a failed `waitFor` as fatal and
  kills the X server; `tools/session/children.js` restarts non-fatal children
  with a flat fixed backoff. This is replaced by the `SUBSYSTEMS` supervisor
  (`src/service/supervisor.js`) and catalog resolution.
- `docs/BUNDLES.md`, `docs/CLI.md`, `docs/DBUS.md` and `systemd/README.md`
  describe the external `dbus-daemon` policy; `scripts/standalone.js` is the
  compile reachability root and `tools/dominux.js` dispatches `service`.

Existing tests establish the server test style: `tests/dbus-message.test.js`
(byte-exact frames, big-endian hand-built packet, partial lengths),
`tests/dbus-bus.test.js` (fake transport, auth, Hello, replies, matches,
pump), `tests/tray-sni.test.js`, `tests/notify.test.js`, and
`tests/dbus-address.test.js`.

---

## 2. Scope and protocol matrix

### 2.1 Transport and SASL

| Area | Round contract |
| --- | --- |
| Transport | AF_UNIX `SOCK_STREAM`. Session socket is `<DOMINUX_RUNTIME_DIR>/bus` (catalog path `bus`). System socket is `/run/dbus/system_bus_socket` (catalog absolute path; a profile may override to `/run/dominux/system_bus_socket`). Path is the shipped transport. |
| Abstract Unix | Listener code supports `unix:abstract=` for tests/future config via `dx_bind_unix_abstract`; not a catalog socket in this round. |
| TCP | Out of scope in this round. `tcp:`/`nonce-tcp:` would need `DBUS_COOKIE_SHA1` and firewalling; no daemon TCP listener is enabled. |
| Address publication | Server generates a 32-hex GUID with `crypto.getRandomValues`; `GetId` returns it; auth `OK <guid>` uses it. Existing session env remains `unix:path=<runtime>/bus`; `guid=` is optional in the client parser. |
| SASL EXTERNAL | Mandatory on Unix: accept leading NUL, `AUTH EXTERNAL <hex-uid>`, verify decoded uid against peer credentials; empty response uses the peer uid. `OK <guid>` then `BEGIN`. |
| SASL ANONYMOUS | Only an explicit standalone/test option; never enabled for session or system catalog services. |
| SASL COOKIE_SHA1 | Deferred with TCP; not implemented for the Unix session/system buses (EXTERNAL is available). |
| FD negotiation | `NEGOTIATE_UNIX_FD` → `AGREE_UNIX_FD` on Unix when FD passing is enabled; otherwise `ERROR`. Auth line/timeout limits apply; binary traffic before `BEGIN` is rejected. |

### 2.2 Framing, endianness and limits

- Fixed 16-byte header, header fields `a(yv)`, body 8-byte aligned; accept both
  `l` and `B` endian markers. Preserve sender endianness and raw body bytes when
  forwarding; only add/rewrite the `sender` header.
- Protocol maximum message length is `2^27` bytes (128 MiB); enforce a lower
  configurable practical maximum (default 32 MiB; config may lower, never raise
  above the protocol cap) before buffering a body.
- Validate signature length ≤ 255, array length ≤ `2^26`, nesting ≤ 32, valid
  UTF-8 and NUL termination, object path/interface/member/error/bus-name grammar,
  required header fields per message type, nonzero serial, valid reply/error
  fields, and header-field signatures matching field codes.
- Flags: `NO_REPLY_EXPECTED` (1), `NO_AUTO_START` (2),
  `ALLOW_INTERACTIVE_AUTHORIZATION` (4); preserve known flags; reject malformed
  unknown fields per spec, accepting unknown additive header fields where
  forwarding must remain transparent.
- Per-connection input/output byte and FD caps; bounded queues; a slow reader is
  disconnected at its output cap and cannot block routing to other clients.
- Serial rules: client serials are nonzero and scoped to the connection; the bus
  allocates its own serials for bus-originated messages. Replies route by
  destination + `replySerial`; never trust a client-supplied `sender`.

### 2.3 FDs, names, routing and matches

- **FD passing:** `unix_fds` + `SCM_RIGHTS`, associated with the message whose
  first byte carried the control data; pending FD batch per connection; `h`
  indices validated against the received count. Server owns held FDs until all
  destination queues flush; close on drop/disconnect; receive with CLOEXEC.
  Max message FDs default 16 (configurable).
- **Unique names:** `:1.N`, monotonic, never reused for the bus lifetime.
  `Hello` is the first binary message on a bus connection; reply assigns the
  unique name, sends `NameAcquired`, broadcasts `NameOwnerChanged`.
- **Well-known names:** validate spec name grammar; ownership queue; `RequestName`
  flags `ALLOW_REPLACEMENT` (1), `REPLACE_EXISTING` (2), `DO_NOT_QUEUE` (4);
  reply codes 1 primary, 2 queued, 3 exists, 4 already owner; `ReleaseName`
  queue promotion; disconnect release; correct `NameAcquired`, `NameLost`,
  `NameOwnerChanged` ordering.
- **Routing:** method calls/replies/errors by unique or well-known destination;
  no activation for signals or `NO_AUTO_START` calls; directed signals route to
  destination, broadcasts go only to matching rules. `org.freedesktop.DBus` is
  handled internally at `/org/freedesktop/DBus`.
- **Match rules:** `type`, `sender` (well-known resolution at delivery),
  `interface`, `member`, `path`, `path_namespace`, `destination`,
  `arg0…arg63`, `arg0namespace`, `eavesdrop`; escaping, duplicate/refcount
  handling, `AddMatch`/`RemoveMatch`; errors `MatchRuleInvalid`,
  `MatchRuleNotFound`; `AddMatch` duplicates count and `RemoveMatch` removes one.
- **Driver API:** `Hello`, `RequestName`, `ReleaseName`, `StartServiceByName`,
  `UpdateActivationEnvironment`, `NameHasOwner`, `ListNames`,
  `ListActivatableNames`, `AddMatch`, `RemoveMatch`, `GetNameOwner`,
  `ListQueuedOwners`, `GetConnectionUnixUser`, `GetConnectionUnixProcessID`,
  `GetAdtAuditSessionData`, `GetConnectionSELinuxSecurityContext`,
  `ReloadConfig`, `GetId`, `GetConnectionCredentials`; properties `Features`,
  `Interfaces`; `Properties`, `Introspectable`, `Peer` (`Ping`,
  `GetMachineId`); signals `NameOwnerChanged`, `NameLost`, `NameAcquired`,
  `ActivatableServicesChanged` when service directories change. Use the spec
  error names (`ServiceUnknown`, `NameHasNoOwner`, `NoReply`, `AccessDenied`,
  `InvalidArgs`, `UnknownMethod`, `UnknownObject`, `MatchRuleInvalid`,
  `LimitsExceeded`, `Spawn.ExecFailed`, `Spawn.ChildExited`, …).
- **Monitoring/eavesdropping:** policy-controlled `eavesdrop=true`;
  `org.freedesktop.DBus.Monitoring.BecomeMonitor(as, u)` for `busctl monitor`/
  `dbus-monitor`; monitors receive copies, own no names and cannot send.
- **Peer/P2P:** `org.freedesktop.DBus.Peer` on the bus/peer object is in scope.
  A separate direct peer transport mode and a P2P client mode are out of scope
  this round; the existing client always performs `Hello`.
- **Activation:** `.service` discovery/parsing, `StartServiceByName`, auto-start
  on method calls, deduplicated in-flight activation, queued calls until name
  acquisition, timeout and failure errors, `UpdateActivationEnvironment`.

### 2.4 System policy subset

Per `SUBSYSTEMS.md` §11, the system bus policy is dominux-native JSON under
`/etc/dominux/bus.d/*.json` (root-owned 0644, no symlinks/world-writable
directories). It is not dbusconfig XML in this round; host
`/etc/dbus-1/system.d/*.conf` compatibility is out of scope and would need a
separate amendment.

Policy file shape (subset):

```json
{
  "version": 1,
  "rules": [
    {
      "effect": "allow",
      "user": "root",
      "own": "org.bluez",
      "sendDestination": "org.bluez",
      "sendInterface": "org.bluez.*",
      "sendMember": "*",
      "sendType": "method_call",
      "receiveType": "signal",
      "eavesdrop": false
    }
  ]
}
```

Supported matching fields are `user` (name or `*`), `group`, `own`, `ownPrefix`,
`sendDestination`, `sendDestinationPrefix`, `sendInterface`, `sendMember`,
`sendType`, `receiveType`, `eavesdrop`. Unsupported fields or rules fail closed
and are reported in the service log. Rules are evaluated most-specific first
(exact name/destination/user over prefix, prefix over wildcard); equal
specificity is deny-first; built-in defaults apply only when no rule matches.
Reload (`SIGHUP`/`ReloadConfig`, root only) is atomic: parse errors keep the
previous policy.

Built-in system defaults:

- `org.freedesktop.DBus` driver methods are allowed to all local users.
- Replies, errors and signals are allowed; receive is allowed.
- Owning well-known names is denied unless the caller is root or a matching
  policy rule allows it (`org.bluez` and system names are root-owned).
- Method calls are allowed only to destinations with an explicit policy allow or
  a known system service definition (`calls allowed, deny unknown`).
- `UpdateActivationEnvironment`, `ReloadConfig`, `BecomeMonitor`, eavesdropping
  and root-name ownership require root/rule authorization.

The session bus uses allow-all send/receive/own, matching `session.conf`.
System-bus authentication always uses peer credentials; the socket is `0666`
only for the system bus, with authorization by policy, never by filesystem mode
alone. SELinux/AppArmor enforcement is out of scope per `ADR-0001`; credential
labels are reported when available but are not an enforcement mechanism.

---

## 3. Service model, resolution and activation

### 3.1 Catalog definitions

Definitions live in `tools/service/catalog/dbus.js` and `dbus-system.js` and
conform to `SUBSYSTEMS.md` §3. `src/subsystems/index.js` exports the builtin
worker key `dbus`; both definitions use `exec.builtin: "dbus"`, and the worker
selects session/system behavior from `DOMINUX_SERVICE`/`DOMINUX_SCOPE` (and
socket declaration).

`dbus` (session scope):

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

`dbus-system` (system scope, opt-in):

```json
{
  "name": "dbus-system",
  "description": "dominux system bus",
  "scope": "system",
  "kind": "daemon",
  "provides": ["dbus-system"],
  "component": null,
  "exec": { "builtin": "dbus" },
  "inherit": "host",
  "prefer": "builtin",
  "sockets": [{
    "name": "bus",
    "path": "/run/dbus/system_bus_socket",
    "mode": 438,
    "activation": "eager"
  }],
  "ready": "notify",
  "readyTimeoutSec": 30,
  "user": "root",
  "group": "root",
  "runtimeDir": "dbus-system",
  "stateDir": "dbus-system",
  "restart": "on-failure",
  "restartSec": 2,
  "startLimit": { "count": 5, "intervalSec": 10 },
  "health": { "kind": "dbus-name", "name": "org.freedesktop.DBus", "bus": "system" },
  "enabledBy": []
}
```

The catalog definition and `SUBSYSTEMS.md` are the normative shape.

The system socket may be overridden to `/run/dominux/system_bus_socket` in a
profile; a live foreign socket always resolves to `inherit`/`host` and is never
replaced. `dbus-system` is never enabled by default and is not installed unless
explicitly enabled (`dominux subsystem install --scope=system`).

### 3.2 Worker entry, environment, paths, readiness and exit codes

- Worker entry: `dominux service exec dbus` (source checkout:
  `jsrex run <share>/tools/dominux.js service exec dbus`). `tools/dominux.js`
  dispatches `service` → `tools/cli/service.js`; `exec` routes to
  `src/service/worker.js`; `src/subsystems/index.js` maps `dbus` to
  `run_dbus` from `src/subsystems/dbus/index.js`. No worker daemonizes.
- Static imports: `src/service/worker.js` imports `src/subsystems/index.js`;
  `scripts/standalone.js` imports `src/service/worker.js` (directly or through
  `tools/cli/service.js`) so every `WORKERS` key is embedded by `jsrex compile`.
  `tools/service/catalog/dbus*.js` are compiled in and tested by the catalog
  test; `tests/service-catalog.test.js` fails if a builtin key is missing.
- Worker context: `run_dbus(ctx)` uses the `SUBSYSTEMS` §5.1 context
  `{ env, runtime, state, log, listen(name), ready(), status(text), stopping(),
  watchdog(), signal }`. `ctx.listen('bus')` returns the inherited listener fd;
  the worker never binds a declared socket when activation env is present. A
  standalone worker may self-bind only with no activation env and
  `DOMINUX_RUNTIME_DIR` set (or `DOMINUX_STANDALONE=1`).
- Environment (read, never recomputed): `DOMINUX_SERVICE` (`dbus` or
  `dbus-system`), `DOMINUX_SCOPE` (`session`/`system`), `DOMINUX_RUNTIME_DIR`,
  `DOMINUX_SERVICE_STATE_DIR`, `NOTIFY_SOCKET`, `DOMINUX_ACTIVATION=1`,
  `DOMINUX_LISTEN_FDS=1`, `DOMINUX_LISTEN_NAMES=bus` (or systemd
  `LISTEN_PID`/`LISTEN_FDS`/`LISTEN_FDNAMES`), `DOMINUX_SESSION_ID`,
  `DOMINUX_MANAGED_BY`, `DISPLAY`/`I3SOCK` and
  `DBUS_SESSION_BUS_ADDRESS=unix:path=<runtime>/bus` for session services,
  `LD_LIBRARY_PATH`/`DOMINUX_SHIM` when the base shim is used, and the service
  definition `env` overrides.
- Paths (from `SUBSYSTEMS.md` §7, manager-created; worker reads env):

| Scope | Runtime root | Service state | Log | Declared socket |
| --- | --- | --- | --- | --- |
| session | `<STATE_DIR>/runtime/<session-id>` | `<STATE_DIR>/service/<session-id>/dbus` | `<STATE_DIR>/logs/<session-id>/dbus.log` | `<runtime>/bus` (mode 0600) |
| system | `/run/dominux` | `/var/lib/dominux/dbus-system` | `/var/log/dominux/dbus-system.log` | `/run/dbus/system_bus_socket` (mode 0666) or profile override |

- Socket activation: `activation: eager`; manager binds `bus` before spawn and
  passes it at fd `3` with `DOMINUX_ACTIVATION=1`,
  `DOMINUX_LISTEN_FDS=1`, `DOMINUX_LISTEN_NAMES=bus` (builtin supervisor), or
  `LISTEN_PID`/`LISTEN_FDS=1`/`LISTEN_FDNAMES=bus` (systemd). The worker uses
  `src/service/activation.js` parsing, accepts connections itself, and must not
  bind/unlink the path. On graceful stop it closes its listener; the manager
  unlinks the path it owns. A worker in a catalog with a missing declared
  socket in activation env exits `2`.
- Readiness: after listener setup, authentication path and driver state are
  initialized, the worker performs an internal loopback probe against the
  inherited listener: authenticate, `Hello`, and `org.freedesktop.DBus.GetId`/
  `ListNames` must answer; then `ctx.ready()` sends `READY=1` through
  `$NOTIFY_SOCKET` (using `rt:systemd.notify`/the worker helper). `STATUS=…`
  reports session/system bus readiness. Readiness must not be sent before the
  `org.freedesktop.DBus` driver answers. Failure to answer by
  `readyTimeoutSec` (30 s) is `readiness-timeout` and the worker exits nonzero.
- Exit codes follow `SUBSYSTEMS.md` §5.4: `0` clean SIGTERM/SIGINT stop;
  `1` runtime failure; `2` configuration/usage error (bad env, missing declared
  socket, invalid system policy); `75` temporary failure when retryable. On
  SIGTERM/SIGINT send `STOPPING=1`, stop accepting, close clients/queues and
  exit `0` within `stopTimeoutSec`; name-owned state and pending work are not
  persisted across restarts (clients reconnect and re-register).

### 3.3 Activation backend and system policy

- `.service` discovery: session directories under `$XDG_DATA_HOME/dbus-1/services`
  and `$XDG_DATA_DIRS/dbus-1/services`; system directories under
  `/usr/share/dbus-1/system-services` and `/usr/local/share/dbus-1/system-services`
  (root-owned only). Parse `[D-BUS Service]` `Name`, `Exec`, `User`,
  `SystemdService`, `AssumedAppArmorLabel`; tokenize `Exec` directly (no shell).
- Preferred backend: the builtin supervisor’s JSON-lines control socket
  `<DOMINUX_RUNTIME_DIR>/service.sock` (`SUBSYSTEMS.md` §8.2, same-uid/root
  `SO_PEERCRED`). The bus maps a service name to a catalog unit via
  `X-Dominux-Service=<unit>` in the `.service` file or a catalog entry whose
  `readyName` matches; it sends `{"id":n,"op":"start","name":"<unit>"}` and
  waits for name ownership plus the supervisor response. Activation requests
  are deduplicated, queued and bounded; `StartServiceByName` returns 1 after
  name ownership, 2 if already running; timeouts/failures return
  `NoReply`/`ServiceUnknown`/`Spawn.*`.
- `SystemdService=`: when the supervisor/systemd manager owns that unit, the
  supervisor/systemd starts it; the bus does not call a host user manager for a
  private session bus by default.
- `exec` fallback: when no supervisor mapping exists and the backend is
  `exec` (standalone/tests, or an explicitly configured external `.service`),
  the worker spawns the parsed argv directly, same user, inherited bus env, no
  shell, and waits for name acquisition or timeout. System-bus activation is
  root-only, uses root-owned service files, and defaults to the
  supervisor/systemd backend; direct system exec is disabled unless explicitly
  configured.
- `UpdateActivationEnvironment`: updates a map for subsequent activations only;
  system bus policy denies it by default.
- System policy is the JSON subset in §2.4; session bus policy is allow-all.
  Policy checks apply to own, send, receive, eavesdrop and monitor requests,
  using `SO_PEERCRED` uid/gid; the supervisor control socket and system bus
  never use filesystem mode alone as authorization.

### 3.4 Resolution and CLI mapping

`tools/session/components.js` keeps package names and external binary policy;
`tools/service/resolve.js` implements the six modes. For `dbus`:

| Input | Resolution/start |
| --- | --- |
| Nested session with live host `DBUS_SESSION_BUS_ADDRESS`/socket | `inherit`; no worker, client env points at host |
| Explicit profile `services.dbus = "builtin"` or `--dbus=builtin` | `builtin` when `dbus` is in `WORKERS`; otherwise `missing`/plan error |
| Default full session after M4/M5 | `builtin` (before M4, profiles needing portals/secrets may resolve `system` per `SUBSYSTEMS.md` §15.3) |
| `--dbus=external` or profile `"external"` | Skip builtin; resolve `system` then `bundle` (`dbus-daemon`), else `missing` |
| `"off"`/`false` or not enabled by profile | `disabled`; no `DBUS_SESSION_BUS_ADDRESS` exported, dependents degrade |
| `--inherit`/`--builtin`/`--system`/`--bundle` | Same general resolution overrides as `SUBSYSTEMS.md` §4 |

`dbus-system` resolution: `inherit(host: live /run/dbus/system_bus_socket)` →
`builtin` (only when explicitly enabled/system scope and no live host socket) →
`system` (`dbus-daemon --system`) → `missing`; default `disabled`. A non-root
coordinator reports system scope unavailable with a hint and never spawns it.

Non-fatal behavior: `dbus` is a daemon with `fatal: false`, socket eager and
`restart: on-failure`; its failure marks the unit failed and logs it, but does
not end the session or the X server. Services that `wants`/`after` `dbus`
(notify, sni, portal, secrets, audio) degrade; `dbus-system` failure propagates
only to system-scope `requires` dependents such as `bluetooth`. The coordinator
must not use the old fatal `waitFor` path in `tools/cli/session.js`; the
supervisor owns the socket and readiness.

---

## 4. Native dependency and ABI decision

### 4.1 Rung decision

Per `VENDORING.md` §2.1, the builtin message bus is **rung (b): own broker in
JS** reusing `src/dbus` codec/message over a pollable Unix socket. No
`dbus-daemon` (GPL-2+/AFL-2.1; forbidden for the MIT binary), no `libdbus-1`.
`dbus-broker` remains conditional only: Apache-2.0 is allowed, but LGPL-2.1+
libsystemd/sd-bus requires separate `.so`/system `dlopen` and full notices; it
is not the default and not embedded. `zbus` (MIT) is rung (d) with a written
size rationale only; not preferred. System `libsystemd`/sd-bus optional
compatibility via rung (e) `dlopen` is allowed only if a client needs it, never
a hard link dependency.

No `libdominux-dbus.so.1` is built in this round; the broker is pure JS in the
bundle. If profiling later requires a C core, it must be a separate
`libdominux-dbus.so.1` with flat `dxdbus_*` ABI per `ADR-0003`, stripped ≤ 512 KiB,
and `native/libs.manifest`/budget/notice updates per `ADR-0002`. The current JS
path adds no vendor source, no license notice and no embedded `.so` bytes.

### 4.2 Base shim additions (rung a, per ADR-0003)

Additions belong to the **base** `libdominux.so.1` (syscall-only, still
`NEEDED ⊆ {libc, libm, libgcc_s, libpthread, libdl}`, stripped ≤ 128 KiB) and
are wired through `src/backend/` only:

- `dx_peer_cred(fd, out)` (`SO_PEERCRED`: pid/uid/gid) for EXTERNAL,
  authorization and `GetConnectionCredentials`; shared with the supervisor
  control socket (`SUBSYSTEMS.md` §8.2).
- `dx_bind_unix_abstract(fd, name, mode)` for abstract test/future listeners;
  existing `dx_bind_unix` remains path-based.
- `dx_dup3(oldfd, newfd, flags)` for supervisor fd-3 handoff; `dx_socket_dgram_unix`
  is the shared notify/control addition from `SUBSYSTEMS.md` §1, not bus-only.
- CLOEXEC handling on received FDs: change `dx_recv_fds` to receive with
  `MSG_CMSG_CLOEXEC` (or add a flagged variant), and expose
  `dx_set_cloexec`/`dx_dup_cloexec` through the same adapter so activation
  cannot inherit a client FD.
- Existing `dx_socket_unix`, `dx_bind_unix`, `dx_listen`, `dx_accept`,
  `dx_set_nonblock`, `dx_poll`, `dx_recv_fds`, `dx_send_fds`, `dx_close`,
  `dx_alloc`/memory helpers remain the transport basis.

All shim calls stay behind `src/backend/shim.js` with shared wrappers in
`src/backend/sock.js` (or a bus-specific `src/backend/dbusd.js` for accept/FD
queue helpers); `src/dbusd/*` and `src/subsystems/dbus/*` never import `rt:ffi`.
Tests inject a fake transport; missing/misbehaving base-shim symbols return
`Error` values and never take down X11 or the worker host.

### 4.3 Module layout

| Path | Responsibility |
| --- | --- |
| `src/dbus/match.js` | Shared match-rule parser/formatter/matcher; server uses it; client may adopt it later |
| `src/dbus/validate.js` | Bus/unique names, paths, interfaces, members, error names, signatures |
| `src/dbus/{message,codec,address}.js` | Existing shared codec, hardened framing, raw body preservation, abstract/guid address support |
| `src/dbusd/main.js` | Worker-side bus bootstrap used by `run_dbus`; config, driver self-check, ready/stop |
| `src/dbusd/listener.js` | Inherited fd intake, standalone path/abstract bind, accept, stale-socket safety |
| `src/dbusd/transport.js` | Per-connection read/write buffers, framing, FD batching, queues |
| `src/dbusd/auth.js` | Server SASL EXTERNAL/ANONYMOUS, FD negotiation, timeouts |
| `src/dbusd/connection.js` | Connection record: auth phase, credentials, unique name, names, matches, queues |
| `src/dbusd/names.js` | Name ownership/queue/replace/release transitions and signals |
| `src/dbusd/route.js` | Destination resolution, replies, signals, match fanout, monitor copies |
| `src/dbusd/driver.js` | Driver methods/signals, Properties, Introspectable, Peer, Monitoring |
| `src/dbusd/match_index.js` | Match storage/lookup |
| `src/dbusd/policy.js` | Session allow-all and `/etc/dominux/bus.d/*.json` system subset |
| `src/dbusd/services.js` | `.service` discovery/parsing and activation queues |
| `src/dbusd/supervisor.js` | Control-socket activation backend + explicit exec fallback |
| `src/dbusd/introspect.js` | Static driver XML |
| `src/dbusd/loop.js` | Poll/drain/route/flush tick, deadlines, fairness |
| `src/dbusd/limits.js` | Protocol/queue/connection limits and errors |
| `src/subsystems/dbus/index.js` | `run_dbus(ctx)`; reads `DOMINUX_SCOPE`, `ctx.listen('bus')`, `ctx.ready()` |
| `src/subsystems/index.js` | Static `WORKERS` map including `dbus: run_dbus` |
| `src/service/worker.js` | Existing worker bootstrap; imports `WORKERS`; dispatches `service exec dbus` |
| `scripts/standalone.js` | Static import of `src/service/worker.js`/worker map for compile reachability |

`src/service/*` must not import `tools/*`; the catalog and resolver live under
`tools/`, while worker code uses only `src/` and the `SUBSYSTEMS` context.

---

## 5. Milestones and acceptance tests

All unit tests run with
`jsrex test 'projects/dominux/tests/**/*.test.js'` and `sh scripts/check.sh`.
Tests use fake transports/hand-built frames and never require a real daemon.
Real-client checks are integration tests that skip with a clear message when
the named tool is absent on the host.

### M0 — shared protocol foundation and worker shell

- Harden `src/dbus/{message,codec,wire,address}.js`; add
  `src/dbus/{match,validate}.js`; add base-shim additions (peer cred, abstract
  bind, `dup3`, CLOEXEC recv) and backend wrappers; add catalog definitions
  `dbus`/`dbus-system`; add `src/subsystems/dbus/index.js` stub and worker map;
  wire `service exec` and `scripts/standalone.js`.
- Acceptance: `tests/dbusd-frames.test.js` (partial headers, both endiannesses,
  limits, invalid UTF-8/path/name/signature, sender rewrite preserving raw
  body); `tests/dbusd-address.test.js` (path/abstract/guid); catalog and
  `service exec --list` tests; shim export/NEEDED/size gates in
  `scripts/check.sh`.

### M1 — auth, listener, Hello and basic routing

- Inherited fd 3 path; standalone self-bind; SASL EXTERNAL/`NEGOTIATE_UNIX_FD`;
  `Hello`, unique names, `NameAcquired`, `NameOwnerChanged`,
  `RequestName`/`ReleaseName` basics; method-call/reply/error routing;
  `ListNames`/`NameHasOwner`/`GetNameOwner`.
- Acceptance: `tests/dbusd-auth.test.js` (fake peer cred, EXTERNAL match/mismatch,
  empty response, FD negotiation, BEGIN, timeout/bad command);
  `tests/dbusd-bus.test.js` (two clients, replies, errors, disconnect);
  `tests/dbusd-loop.test.js` (partial frames, slow reader, backpressure);
  `tests/service-activation.integration.test.js` (real fd 3, connect/echo,
  stop/unlink).
- Real clients: `dbus-send --session --print-reply --dest=org.freedesktop.DBus
  /org/freedesktop/DBus org.freedesktop.DBus.ListNames`,
  `gdbus call --session --dest org.freedesktop.DBus --object-path
  /org/freedesktop/DBus --method org.freedesktop.DBus.GetId`,
  `busctl --address=unix:path=… list`.

### M2 — full names, matches, driver and consumer compatibility

- Complete name queue/flags/replace/disconnect transitions; all match rules and
  signal fanout; Properties/Introspectable/Peer; connection credentials;
  `UpdateActivationEnvironment`; limits/error names; existing notify/SNI/bt
  agent request/reply flows.
- Acceptance: `tests/dbusd-names.test.js` (flag matrix, queue promotion,
  replacement, release codes, disconnect signals, non-reused unique names);
  `tests/dbusd-match.test.js` (escaping, `path_namespace`, well-known sender,
  `arg0`/`arg0namespace`, duplicate rules); `tests/dbusd-driver.test.js`;
  existing `tests/notify.test.js`, `tests/tray-sni.test.js`,
  `tests/tray-bt.test.js` against the real worker.
- Real clients: `dbus-send` RequestName/ReleaseName; `gdbus` calls; `busctl
  list/tree/introspect/status`; `dbus-monitor --session` observes
  `NameOwnerChanged` and method traffic.

### M3 — FD passing, monitoring and robustness

- SCM_RIGHTS receive/forward/queue ownership and limits; `BecomeMonitor` and
  policy-controlled eavesdrop; auth/queue/FD leak cleanup; endianness stress.
- Acceptance: fake-transport FD tests; `tests/dbusd-monitor.test.js` (monitor
  clears names, receives copies, cannot send); optional C probe
  `tests/dbusd/fd_probe.c` (compiled only when a compiler/libdbus is present)
  sends an FD through the bus and checks receiver usability and slow-destination
  ownership; `tests/dbusd-limits.test.js`.
- Real clients: `busctl monitor`/`dbus-monitor`; `gdbus`/libdbus FD probe;
  existing `src/tray/energy/logind.js` shape mocked against a service returning
  `h` (client-side FD support remains a separate item).

### M4 — activation, policy, system bus and supervisor socket

- `.service` discovery/parser; `StartServiceByName` and auto-start queues;
  supervisor control-socket backend plus explicit exec fallback; system JSON
  policy subset/default deny; `dbus-system` opt-in scope; `ReloadConfig`;
  inherited `bus` socket across worker restart.
- Acceptance: `tests/dbusd-services.test.js` (valid/invalid service files, argv
  tokenization without shell, duplicate names, dedupe, timeout, child exit,
  `NO_AUTO_START`, queued call delivery); `tests/dbusd-policy.test.js`
  (session allow-all, system defaults, user/group/own/send/eavesdrop rules,
  malformed/unsupported fail-closed, reload atomicity);
  `tests/dbusd-supervision.test.js` (fake control socket, fd 3, stale socket,
  live foreign socket → host, bus restart with socket retained);
  `tests/service-catalog.test.js` and `tests/service-render.test.js` additions.
- Real clients: temporary `.service` with `Exec` starting a client that calls
  `RequestName`; `dbus-send`/`gdbus` auto-start; `busctl --address=… call …
  StartServiceByName`; policy fixture on a temp system-bus address; `dbus-monitor`
  across restart. Do not touch `/run/dbus/system_bus_socket` in tests.

### M5 — session integration, defaults, release and recovery

- Wire `tools/service/resolve.js`, `tools/session/components.js`/`plan.js`,
  `tools/cli/session.js` and profiles to `builtin`/`system`/`inherit`/`disabled`
  and `--dbus=builtin|external`; ensure non-fatal bus start and `$NOTIFY_SOCKET`
  readiness; add systemd templates/units as catalog-derived artifacts; update
  docs (`docs/DBUS.md`, `BUNDLES.md`, `CLI.md`, `systemd/README.md`); verify
  compiled release embeds the worker.
- Acceptance: updated `tests/session.test.js` and `tests/subsystem-cli.test.js`
  for resolution/env/plan and non-fatal failure; `scripts/standalone.js`
  reachability; full `jsrex test` and `sh scripts/check.sh`; integration matrix
  with `dbus-send`, `gdbus`, `busctl`, `dbus-monitor`; kill/restart bus while
  supervisor keeps listener and assert X server/session survives and a new
  client connects; optional bar notify/SNI reconnect test.

---

## 6. Risks, open questions and proposed foundation amendment

- **Existing client gaps:** `src/dbus/bus.js` has no reconnect/backoff and no
  FD passing; a crashed bus is isolated at process level, but bar notify/SNI
  need a client reconnect path to recover without restarting the bar.
- **Protocol edge cases:** replacement/queue ordering, match refcounting and
  `argN` semantics, monitor visibility, well-known sender rules and FD
  association are the failure-prone parts; compare every milestone against
  `dbus-daemon` behavior and hand-built fixtures.
- **Activation integration:** the supervisor control socket schema
  (`SUBSYSTEMS.md` §8.2) has no activation-specific op; this spec uses
  `op: "start"` plus name-acquisition waiting. Mapping standard `.service`
  files to catalog units needs an explicit convention (`X-Dominux-Service` or
  matching `readyName`) and must be fixed before M4.
- **System bus policy:** `SUBSYSTEMS.md` §11 mandates JSON policy under
  `/etc/dominux/bus.d/*.json`; host dbusconfig XML is not read. If a builtin
  system bus must consume distro policy, that is a separate compatibility spec.
  The system-bus scope is opt-in and root-only; non-root coordinators report
  `needs-system-manager`.
- **Socket ownership and process spawning:** `DIRECT` fd-3 inheritance and
  non-CLOEXEC fd hygiene depend on `rt:process`; verify in the M4 integration
  test and add an explicit fd mapping only if the foundation permits it.
  Supervisor restart keeps the listener but cannot preserve established
  connections or matches; clients must re-Hello/re-register.
- **Base shim budget:** the additions must keep `libdominux.so.1 ≤ 128 KiB` and
  NEEDED allowlist. No feature `.so`/vendor code is added for the bus; a later C
  broker needs the separate `libdominux-dbus.so.1` ABI/notice/budget path.
- **Real-client availability:** `dbus-send`, `gdbus`, `busctl`, `dbus-monitor`
  and a C FD probe vary by host; unit tests stay dependency-free and integration
  tests skip explicitly rather than silently passing.
- **Out of scope:** TCP/`DBUS_COOKIE_SHA1`, full dbusconfig XML, SELinux/
  AppArmor enforcement, `org.freedesktop.systemd1.Manager`, direct P2P client
  mode, and host system-bus replacement. Abstract Unix is test/future only in
  this round.

**Foundation alignment (incorporated):** `SUBSYSTEMS.md` §12.1 now lists
`dbus-system` readiness as `notify / socket`; this spec keeps `ready: "notify"`
for both `dbus` and `dbus-system` (worker sends `READY=1` only after
`org.freedesktop.DBus` answers, as required by ADR-0001 §7), retaining `health: {
kind: "dbus-name", name: "org.freedesktop.DBus", bus: "system" }`. Keep the
catalog row and its render/test fixtures aligned.

---

## Milestone checklist

### M0 — shared protocol foundation and worker shell

- [ ] Harden `src/dbus/{message,codec,wire,address}.js` and add `src/dbus/{match,validate}.js`.
- [ ] Add base-shim `dx_peer_cred`, `dx_bind_unix_abstract`, `dx_dup3`/CLOEXEC receive and `src/backend/` wrappers.
- [ ] Add `tools/service/catalog/{dbus,dbus-system}.js`, `src/subsystems/dbus/index.js`, worker map entry and `service exec` wiring.
- [ ] Add `scripts/standalone.js` static import/reachability for the worker map.
- [ ] Land frame/address/shim/catalog acceptance tests and pass `scripts/check.sh` gates.

### M1 — auth, listener, Hello and basic routing

- [ ] Implement inherited fd 3 listener, standalone self-bind and SASL EXTERNAL/FD negotiation.
- [ ] Implement `Hello`, unique names, basic names and method/reply/error routing.
- [ ] Add `dbusd-auth`, `dbusd-bus`, `dbusd-loop` and fd-3 activation integration tests.
- [ ] Verify `dbus-send`, `gdbus` and `busctl` against a temporary session bus.

### M2 — full names, matches, driver and consumer compatibility

- [ ] Complete name queue/flags/replace/disconnect behavior and signal ordering.
- [ ] Implement all match-rule keys, signal fanout, driver API, Properties, Introspectable and Peer.
- [ ] Add names/match/driver tests and run notify/SNI/bt-agent flows against the worker.
- [ ] Verify `dbus-monitor`, `busctl list/tree/introspect/status` and `gdbus` calls.

### M3 — FD passing, monitoring and robustness

- [ ] Implement SCM_RIGHTS receive/forward/ownership, FD limits and CLOEXEC cleanup.
- [ ] Implement `BecomeMonitor`, policy-controlled eavesdrop and FD/queue leak tests.
- [ ] Add monitor/limits tests and an optional real FD-passing C probe.
- [ ] Verify `busctl monitor`/`dbus-monitor` and a mocked logind-style `h` call.

### M4 — activation, policy, system bus and supervisor socket

- [ ] Implement `.service` discovery/parsing, `StartServiceByName`, auto-start and activation queues.
- [ ] Implement supervisor control-socket activation backend plus explicit exec fallback.
- [ ] Implement `/etc/dominux/bus.d/*.json` policy subset/default deny, `ReloadConfig` and opt-in `dbus-system`.
- [ ] Add activation/policy/supervision tests and socket-retained restart coverage.
- [ ] Verify temp `.service` activation, `busctl StartServiceByName` and policy fixtures with real clients.

### M5 — session integration, defaults, release and recovery

- [ ] Wire resolution modes, `--dbus=builtin|external`, non-fatal startup and `$NOTIFY_SOCKET` readiness into session components/plan.
- [ ] Add manager-derived systemd templates/units and update DBUS/BUNDLES/CLI/systemd docs.
- [ ] Ensure compiled release embeds the worker and passes catalog/reachability checks.
- [ ] Add session/subsystem CLI tests and full `jsrex test`/`scripts/check.sh` run.
- [ ] Run the real-client matrix and bus kill/restart isolation recovery test.
