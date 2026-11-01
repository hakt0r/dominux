# Network transparency

dominux speaks the X11 wire protocol over more than a unix socket. The same
codec, resource model and extension dispatch serve a TCP client, so a remote
`DISPLAY=host:N` is a first-class session, not a proxy.

## Listening

The transport is opt-in; the default is the local socket only, matching a
modern Xorg.

```sh
dominux --server -- -listen tcp :1        # unix + tcp on 6001
dominux --server -- -listen tcp -port 6110 :1
dominux --server -- -nolisten unix -listen tcp :1
dominux --server -- -nolisten tcp :1      # local only again
```

| Flag | Meaning |
| --- | --- |
| `-listen unix` | `/tmp/.X11-unix/XN` (the default) |
| `-listen tcp` | `0.0.0.0:(6000 + N)`, or `-port` |
| `-listen all` | both |
| `-nolisten tcp` | remove one transport |
| `-nolisten` | bind no listener at all (useful only with the Wayland socket) |
| `-port N` | TCP port, default `6000 + display` |

The TCP listener uses `SO_REUSEADDR`, accepted sockets get `TCP_NODELAY`, and
both transports share one poll loop and one per-client output queue.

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

## Using it

```sh
# direct, with a cookie in ~/.Xauthority
DISPLAY=host1.local:1 xdpyinfo

# or let ssh carry the display and its cookie
ssh -X user1@host1.local xterm
```

`ssh -X` works with a unix-only server too: sshd forwards the display to the
local socket. `-listen tcp` is for direct connections and for clients that
cannot reach a unix socket.

## Security

- A TCP listener is a network service. Keep access control enabled and add the
  narrowest address that works; `xhost +` is a debugging switch.
- `-noauth` plus `-listen tcp` is an unauthenticated display server. Never do
  both on an untrusted network.
- The cookie file is read once at startup (`-auth`, default
  `/root/.Xauthority`); it is not re-read when a client connects.
- The server binds IPv4 only. IPv6 peers reach it through an IPv4-forwarding
  socket (or ssh), not directly.
