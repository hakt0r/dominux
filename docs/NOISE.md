# Noise budget

`tools/noise.js` boots a headless session, runs a fixed client matrix, and
counts every stderr line against a table of known buckets. It is a measurement
tool, not a fixer: its job is to make the server's noise visible and countable
so the rest of the team can watch it go down.

Every line is classified into exactly one bucket by the first matching regex in
`tools/noise-patterns.js`. `severity: 'error'` lines count against a budget;
`warn` lines are noise worth watching; `info` lines are expected chatter. When
the error count exceeds `--budget`, the tool exits non-zero.

## How to run

From the repo root:

```sh
# canonical invocation (release binary)
./target/release/jsrex run projects/dominux/tools/noise.js

# or the wrapper, which resolves the binary and the cwd for you
sh projects/dominux/scripts/noise.sh
```

Flags:

| Flag | Meaning |
| --- | --- |
| `--display N` | Pin the display to `N` instead of searching the free range 88..93 |
| `--budget K` | Allow up to `K` error lines; default `0` (any error fails the run) |
| `--json` | Emit the raw report as JSON for machine use |
| `--color` | Color the human table (off by default) |

The tool always finds a free display, writes a scratch log to
`/tmp/dominux-noise-<display>.log`, and cleans up: it kills the exact server PID
it spawned and removes its socket and lock.

## The buckets

"Status" is from the headless client matrix (`xdpyinfo`, `xrdb`, `xsetroot`,
`xeyes`, `xclock`, `xterm`, `glxinfo -B`, `xdpyinfo -ext GLX`,
`terminator --version`). Buckets that only appear when the full session (i3 +
autostart) runs are marked "needs full session" — the client matrix does not
launch a window manager, so it cannot trigger them.

| id | owner | severity | exemplar | status |
| --- | --- | --- | --- | --- |
| `glx-xcb` | glx | error | `[xcb] Extra reply data still left in queue` | quiet |
| `glx-dri3` | glx | error | `glx: failed to create dri3 screen` | quiet |
| `glx-driver` | glx | error | `failed to load driver: radeonsi` | quiet |
| `glx-fbconfig` | glx | error | `No matching fbConfigs or visuals found` | quiet |
| `glx-drisw` | glx | error | `glx: failed to create drisw screen` | quiet |
| `glx-libgl` | glx | error | `libGL error: …` | quiet |
| `xkb-load` | xkb | error | `Error loading new keyboard description` | quiet |
| `server-crash` | expected | error | `TypeError: …` | quiet |
| `glx-absent` | app | info | `glxinfo: Error: couldn't find RGB GLX visual or fbconfig` | expected (1/run) |
| `app-fontset` | app | warn | `Warning: Missing charsets in String to FontSet conversion` | expected (2/run) |
| `app-compositor` | app | warn | `Unable to connect to the compositor` | quiet |
| `wm-keysym` | wm | warn | `Could not translate string to key symbol` | quiet |
| `wm-cairo` | wm | warn | `Surface … is not initialized, skipping drawing.` | quiet |
| `session-polkit` | session | warn | `polkit …` | quiet |
| `session-keyring` | session | warn | `keyring …` | quiet |
| `session-enved` | session | warn | `enved …` | quiet |
| `session-dconf` | session | warn | `dconf …` | quiet |
| `session-scope-bus` | session | warn | `Failed to connect to user scope bus` | quiet |
| `session-dbus-name` | session | warn | `Distributor service name already in use` | quiet |
| `session-dbus-address` | session | warn | `Process already running (98:Address already in use)` | quiet |
| `session-autostart` | session | warn | `kdeconnect / xwaylandvideobridge / …` | quiet |
| `server-error` | expected | error | `… ERROR …` (server log) | quiet |
| `server-warn` | expected | warn | `… WARN …` (server log) | quiet |
| `server-info` | expected | info | `INFO dominux: dominux 0.1.0 …` | expected (2/run) |
| `unmatched` | unknown | warn | (any line with no bucket yet) | quiet |

## What a clean run looks like

A clean run has **zero** `error` lines, so the default budget passes:

```text
dominux noise :88 — 5 lines, 0 error(s), budget 0
clients: 9 run, 0 skipped, 3 timed out
glx-absent              1  glxinfo: Error: couldn't find RGB GLX visual or fbconfig
app-fontset             2  Warning: Missing charsets in String to FontSet conversion
server-info             2  … INFO dominux: dominux 0.1.0 …
verdict: PASS — 0 error(s) vs budget 0
scratch log: /tmp/dominux-noise-88.log
```

The remaining lines are expected:

- `glx-absent` and `app-fontset` are the *client* noticing something absent. dominux
  advertises GLX and DRI3 only on the DRM/KMS backend, where it owns a render
  node; a headless or nested screen has none, so `glxinfo` correctly reports
  "couldn't find RGB GLX visual or fbconfig" instead of Mesa trying a driver and
  spraying forty lines of failure.
- `server-info` is the banner and the listening line.

## Known limitation: exit cleanup

`onSignal(SIGTERM)` in the jsrex runtime does not currently keep the signal
blocked process-wide: a `SIGTERM` can still take the default action and kill the
server before its `finally` block runs. dominux therefore removes the socket and
lock itself: `dominux session` and `dominux session --stop` call
`release_display()`, and a server that finds a lock whose pid is dead reclaims
the display instead of refusing to start.
