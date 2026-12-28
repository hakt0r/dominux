# Network transparency

dominux speaks the X11 wire protocol over more than a unix socket. The same
codec, resource model and extension dispatch serve a TCP client, so a remote
`DISPLAY=host:N` is a first-class session, not a proxy.

## Listening

The transport is opt-in; the default is the local socket only, matching a
modern Xorg.

```sh
dominux --server -- -listen tcp :1                         # tcp on 6001, legacy wildcard
dominux --server -- -listen tcp -listen-host 127.0.0.1 :1  # loopback only
dominux --server -- -listen tcp -listen-host 100.64.0.7 -port 6110 :1
dominux --server -- -listen tcp -listen-host ::1 :1        # IPv6 loopback
dominux --server -- -nolisten unix -listen tcp :1
dominux --server -- -nolisten tcp :1                       # local only again
```

| Flag | Meaning |
| --- | --- |
| `-listen unix` | `/tmp/.X11-unix/XN` (the default) |
| `-listen tcp` | TCP listener; `-listen-host` or `0.0.0.0`, port `6000 + N` or `-port` |
| `-listen all` | both |
| `-nolisten tcp` | remove one transport |
| `-nolisten` | bind no listener at all (useful only with the Wayland socket) |
| `-port N` | TCP port, default `6000 + display` |
| `-listen-host ADDR` | bind address for TCP: IPv4, IPv6 or hostname (aliases `-bind-host`, `-tcp-host`) |

The host bind goes through the shim's `dx_bind_tcp_host(fd, host, port)`
(`libdominux.so.1`), which accepts numeric IPv4/IPv6 addresses plus
`localhost` and returns negative errno-style values on failure. The legacy
`dx_bind_tcp(fd, port)` wrapper is unchanged and still binds `INADDR_ANY`.
The listener uses `SO_REUSEADDR`, accepted sockets get `TCP_NODELAY`, and both
transports share one poll loop and one per-client output queue.

### Host bind default policy

- `-listen tcp` without a host flag keeps the historical wildcard
  `0.0.0.0` default for compatibility, but this is **not** the recommended
  policy. Bind `127.0.0.1` (or `::1`), or bind the exact WireGuard/Tailscale
  address that peers use.
- Prefer a tunnel (`ssh -L`, WireGuard, Tailscale) and the unix socket; a
  direct listener is for clients that cannot reach a unix socket.
- The mesh service (`~/.config/dominux/mesh.json`) defaults to loopback
  `127.0.0.1:7444`. A non-loopback `listen` (or `bind_host`) is allowed only
  as an explicit config write and carries a network-exposure policy warning;
  wildcard binds warn separately. Prefer the tunnel/tailscale address over
  `0.0.0.0`.

## Access control

Access control is enabled by default. A unix client is local by construction.
A TCP client is admitted when it arrives over loopback or when its address is
in the host list. Authentication (`MIT-MAGIC-COOKIE-1`) is checked separately
and is still required unless the server runs with `-noauth`.

`xhost` drives the list through `ChangeHosts`, `ListHosts` and
`SetAccessControl`:

```sh
DISPLAY=host:1 xhost                 # enabled, only authorized clients can connect
DISPLAY=host:1 xhost +192.0.2.7      # add one address
DISPLAY=host:1 xhost -192.0.2.7      # remove it
DISPLAY=host:1 xhost +               # disable access control (test only)
DISPLAY=host:1 xhost -               # enable it again
```

Family `Internet` (IPv4) and `Local` (host name) entries are stored. The
server reports its list in `ListHosts` order, so a copy of the stock `xhost`
client round-trips.

### xhost / MIT-MAGIC-COOKIE auth policy

- Keep access control enabled and add the narrowest address that works.
  `xhost +` is a debugging switch, never a network policy. The policy helper
  (`src/mesh/bind.js`) rejects a non-loopback bind with access control
  disabled or with `xhost +`.
- A non-loopback TCP bind requires MIT-MAGIC-COOKIE-1 auth (`-auth FILE`,
  not `-noauth`) and an existing Xauthority file. `-noauth` is for loopback
  testing only; `-noauth` plus a non-loopback bind is rejected by policy.
- The cookie file is read once at startup (`-auth`, default
  `/root/.Xauthority`); it is not re-read when a client connects. Keep the
  root server cookie and each user's copy separate (`/run/dominux` root-owned
  files vs `~/.Xauthority`); the DM hands the user a `0600` copy on login.
- `rt:x11` and the mesh client load the matching `XAUTHORITY` entry for the
  display and send it in the setup request. A missing cookie for an explicit
  file/display is an Error value, never a silent retry.

## Trust model

| Path | Protection | Policy |
| --- | --- | --- |
| unix socket | local socket permissions | default; local clients only |
| X11 TCP | access control + MIT-MAGIC-COOKIE-1; protocol itself is plaintext | bind loopback or a specific tunnel address; encrypt with WireGuard/Tailscale/ssh |
| mesh peer TCP | per-peer 32-byte token, HMAC-SHA256 challenge/response, protocol version/nonce/replay checks | default loopback; non-loopback only with WireGuard/Tailscale or explicit firewall opt-in; no cloud relay |
| mDNS discovery | optional LAN multicast advertisement, no content | opt-in; static config works without it |

Neither X11 TCP nor raw mesh TCP encrypts payloads. WireGuard/Tailscale/ssh
provide transport encryption; raw LAN use is an explicit opt-in, never the
default. No Tailscale daemon, cloud account, browser viewer or WebRTC relay is
required: mesh follows the tailremote-style simple direct forwarding model
(user-scope rootless agent, configured peers, existing WireGuard/Tailscale/LAN
interface, no bundled userspace VPN stack).

## Using it

```sh
# direct, with a cookie in ~/.Xauthority
DISPLAY=host1.local:1 xdpyinfo

# or let ssh carry the display and its cookie
ssh -X user1@host1.local xterm

# ssh-style simple forwarding for a non-loopback X listener
ssh -L 6001:127.0.0.1:6001 host1.local
```

`ssh -X` and `ssh -L` work with a unix-only server too: sshd forwards the
display to the local socket. `-listen tcp` is for direct connections and for
clients that cannot reach a unix socket.

## Security

- A TCP listener is a network service. Keep access control enabled and add the
  narrowest address that works; `xhost +` is a debugging switch.
- `-noauth` plus a non-loopback `-listen tcp` is an unauthenticated display
  server. Never do both on an untrusted network; prefer `-listen-host
  127.0.0.1` with a tunnel.
- The server binds IPv4 and IPv6 through `dx_bind_tcp_host`; an IPv6 bind
  needs an `AF_INET6` listener socket. The legacy IPv4 wildcard default is
  retained for `dx_bind_tcp` compatibility.
- Mesh peers authenticate with HMAC tokens but do not encrypt; require
  WireGuard/Tailscale or an explicit opt-in for raw LAN, and keep `mesh.json`
  at mode `0600` (tokens, peer list and config are redacted by `mesh service
  show`).

## Status and doctor rows

The mesh service status record reports the listener plus `policy`
(`host`, `port`, `family`, `loopback`, `wildcard`, `token_auth_required`,
`warnings`), and the mesh CLI prints the bind/trust/auth summary.

`dominux doctor` reports:

- `mesh-policy`: config presence and `0600` mode, weak peer tokens, control
  socket and state directory presence/mode, `listen`/`bind_host`/`auth`;
  loopback vs network/wildcard trust with non-loopback warnings and
  non-loopback cookie-auth requirement;
- `x11-bind`: the effective TCP listener (unix only, loopback, network,
  wildcard), `-noauth` warnings/rejection on non-loopback binds, the Xauthority
  file check and xhost/access-control state (`accessControl`/`xhostOpen`);
- `seat-auth`: DM cookie files mode `0600`, root-owned root cookies, separate
  user-owned copies;
- `seat-config`, `seat-devices`, `seat-leases`, `seat-logind`: per-seat
  display/VT/card/input isolation, sysfs/netlink/`ID_SEAT` discovery, lease
  socket and kernel DRM lease support, logind availability;
- `legacy-deps`: no libudev/Avahi dependency expectation (own sysfs/udev parser,
  netlink uevent and own mDNS).
