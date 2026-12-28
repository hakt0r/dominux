# mesh — rootless window proxy over direct TCP

A user-scope agent that shares selected local X11 top-level windows with
configured peers over an existing WireGuard/Tailscale/LAN link. The source app
keeps its X connection and GPU resources on host A; host B creates a proxy X
window managed by B's WM.

## Service wiring

`run_mesh()` (`src/subsystems/mesh/index.js`) starts the manager, serves
`mesh/control`, and — when a session env (`DISPLAY`, `DOMINUX_DISPLAY` display
or X socket, `XAUTHORITY`) is available or connections are injected — opens
separate `rt:x11` client connections for `source`, `proxy`, `inject` and
`clipboard` (`src/mesh/connect.js`). `rt:x11` loads the MIT-MAGIC-COOKIE-1
setup record from Xauthority; explicit auth failures are error values.
`prepare_x_adapters` builds the real adapters:

- **source** — X window enumeration, `DAMAGE` + `GetImage` capture, `_NET_WM_BYPASS_COMPOSITOR`
  direct-scanout guard and optional readback verification (`source-x`, `capture`);
- **proxy** — local X window with source metadata, `x11p` presenter (`auto`:
  DRI3/Present when advertised, PutImage fallback) and memfd surface (`proxy-x`, `present`);
- **inject** — XI2 virtual master + XTest deviceid with core fallback (`inject`, `keys`);
- **clipboard** — X selection window/owner/requestor with INCR and size caps (`clipboard-x`, `clipboard-bridge`).

`create_x_runtime` pumps the source damage/capture, proxy input events, clipboard
selection events and inject connection on one serialized loop (`loop.js`,
`runtime.js`), stopping cleanly on SIGTERM/close.

## Host bind, auth and trust

- `listen` defaults to loopback `127.0.0.1:7444`. An explicit non-loopback
  `listen` (or `bind_host` override) is accepted with a policy warning; prefer
  the WireGuard/Tailscale address over `0.0.0.0`. The native
  `dx_bind_tcp_host(fd, host, port)` wrapper supports IPv4/IPv6 numeric hosts
  and returns negative errno-style errors; legacy `dx_bind_tcp` still binds
  `INADDR_ANY`.
- `auth` (alias `x11_auth`) selects the MIT-MAGIC-COOKIE-1 policy for local X
  connections: `cookie` (default) requires the matching `XAUTHORITY` entry,
  `none` disables cookie auth for test/no-auth displays. Explicit auth errors
  are returned as Error values, not retried.
- Peer TCP uses per-peer 32-byte HMAC-SHA256 tokens; tokens and config stay
  mode `0600` and are redacted by `mesh service show`. Raw LAN TCP is
  authenticated but not encrypted: use WireGuard/Tailscale/ssh, or opt into
  raw LAN explicitly. There is no cloud relay, Tailscale daemon dependency,
  browser viewer or bundled userspace VPN stack — the transport is simple
  direct forwarding in the tailremote spirit.
- `dominux mesh service init --listen HOST:PORT --bind HOST --auth cookie|none`
  plumb the same host-bind and auth policy. `status` includes a `policy`
  record (`host`, `port`, `family`, `loopback`, `wildcard`,
  `token_auth_required`, `warnings`).

`dominux doctor` should report mesh control socket/state/config presence,
config/token file mode, loopback vs network bind warnings, Xauthority root/user
separation and per-seat session isolation.

## C4 fast path

- **Dirty tiles / deflate-raw:** source frames carry only damaged rectangles
  (optional `tile_size` splits them); when both peers negotiate `deflate-raw`
  the frame payload is compressed with the runtime's built-in
  `CompressionStream` (`compress.js`). Raw BGRA remains the fallback.
- **Discovery:** optional own mDNS/DNS-SD over `rt:net` UDP (`mdns.js`, config
  `mdns: true`). No Avahi; pure DNS wire codec and injectable transport.
  Discovered peers appear in `status.mdns`. A bind/send failure degrades to
  `mdns.error` and never fails the service.
- **Presentation:** proxy windows use `x11p` `auto` transport (DRI3/Present
  import when available, PutImage band copy otherwise). DRI3 import failures
  fall back without breaking the frame path.
- **Capture:** shared windows are guarded against direct scanout and captured
  through `GetImage` readback; `verify_readback` can confirm stable BGRA bytes
  for a window before/after subscription.

## Vulkan / GPU surface streaming

Vulkan has no network-transparent command protocol and mesh does not attempt
GPU command remoting. The fast path is **remote surface streaming**: the app
renders locally on A with Vulkan; A reads back/composites the presented surface
(dmabuf/external memory import or renderer readback) into BGRA tiles, compresses
the damaged tiles with `deflate-raw`, and streams them over the same `FRAME`
messages. B presents those frames in a normal proxy window. Explicit sync
fences, hardware video encode and zero-copy dmabuf transport are later
optimizations on the same boundary; virtio-gpu venus/virgl or Vulkan command
remoting over TCP/vsock is not part of this implementation.
