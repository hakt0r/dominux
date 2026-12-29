# The bar

The bundled status strip: user@host, the session menu, i3 workspaces, the
focused window title, the flowing sensor history, the clock, GPU-drawn sensor
gauges, the tray elements, docked XEmbed icons and StatusNotifierItems.
Deliberately smaller than the reference projects — no toolkit dependency, no
layer-shell protocol, no config language.

```
run
 └─ src/bar/main.js          argv + config, redraw loop, sensor tick, i3 poll
     ├─ src/bar/index.js     create_bar(): model → draw list, hit testing
     │   ├─ src/bar/gpu.js   WGSL compute pass → BGRA (wgpu / Vulkan)
     │   ├─ src/bar/paint.js layout → glyph/rect/icon display list
     │   ├─ src/bar/atlas.js glyph coverage grid uploaded to the shader
     │   ├─ src/bar/bitmap.js    8x8 fallback face and glyph inks
     │   ├─ src/bar/font/*   TrueType outlines → anti-aliased bar text
     │   ├─ src/bar/typeface.js  loads the bundled Nerd Font, or null
     │   └─ src/bar/engine.js size, palette, scale
     ├─ src/bar/config.js    ~/.config/dominux/bar.json
     ├─ src/bar/sensors.js   /proc and /sys → one sensor record
     ├─ src/bar/model.js     sensor record + workspaces + elements → segments
     ├─ src/bar/i3.js        i3 IPC: workspace strip and focused title
     ├─ src/bar/x11.js       X11 dock window, PutImage, struts, event pump
     └─ src/tray/*           providers, menus and the XEmbed system tray
```

## Layout

The strip reads left to right in six zones:

1. **Left cluster** — the session (`account`) icon flush against the left padding,
   then `user@host`, a thin divider, and the i3 workspaces. The session icon is
   rendered and hit-tested at its left-cluster position; the remaining providers
   stay right-aligned in the tray.
2. **Title centre** — the focused window title (or notification marquee), centred
   in the actual free span between the left cluster and the monitoring cluster.
3. **History graph** — up to 256 flowing columns plus the live peak bar.
4. **Clock** — its own clear slot after the graph; `day time` when it fits, the
   time alone when space is tight, and omitted before it would crush the graph.
5. **Gauges** — distinct circular rings in order CPU, memory, temperature.
6. **Right tray** — StatusNotifierItem icons, the XEmbed dock when it has icons,
   then audio, bluetooth, network and energy providers, with the notification
   bell as the rightmost item.

Spacing is a height-relative grid: `unit = round(height / 6)` (4 px at the 24 px
reference height, 10 px at the 61 px HiDPI bar), used for the left/right padding
and intra-cluster gaps. Inter-cluster spacing is `max(unit, round(height / 3))`
(8 px at the reference height). Every position and icon size is rounded to whole
pixels. The layout object (`dominux bar --dump-layout`) exposes the computed
`left_end`, `title_left`/`title_right`, `history_x`/`history_width`,
`clock_x`/`clock_width`, `gauge_left`/`gauge_right`, `gauge_slots`, `sni`, `dock`,
`notify` and provider `slots`.

Gauges sit directly left of the right tray with one inter-cluster gap; the
XEmbed dock is sized dynamically to its occupied icon slots (zero width when
empty), so the spare width flows into the title centre instead of leaving a dead
band. The notification bell is the rightmost bar item, after the provider strip,
and its pulse ring and badge fit inside the right padding. The notification
centre and toasts are anchored to the right edge of the panel output.

Gauges share one diameter (`0.32 × height`), stroke half-width (`0.07 × height`)
and an even pitch (one gauge per `height` px). The WGSL shader paints a dim tinted
track for every gauge, an anti-aliased level arc with rounded end caps, and the
CPU/MEM/TEMP Nerd-Font glyph is optically centred at high contrast inside the
ring. Hovering or clicking anywhere on the ring disc picks the gauge and shows
its tooltip, clamped clear of the dock child window; provider level rings share
one uniform badge radius and stay inside the right padding.

## Tray

The right side of the bar is the tray: the audio, bluetooth, network and energy
elements, then the notification bell at the right edge, with the XEmbed dock and
StatusNotifierItem icons left of the providers; the history graph, clock and
gauges sit just left of the tray. See [`TRAY.md`](./TRAY.md) for the
provider contract and [`TRAY-POPUP.md`](./TRAY-POPUP.md) for the menu host.

* `src/tray/dock.js` owns the `_NET_SYSTEM_TRAY_Sn` selection and reparents
  classic XEmbed icons into the bar window; the icons are real X windows the
  server composites over the `PutImage` frame.
* `create_net` / `create_bt` / `create_energy` (in `src/tray/net`, `bt`,
  `energy`) are pure providers: a bar element plus a menu model. Each degrades
  to an inert element when its service is missing.
* Menus are HTML rendered by WebKit offscreen and blitted into an
  override-redirect popup. WebKitGTK's own compositor needs EGL/GLX, which
  dominux's server does not provide, so the snapshot path is the portable one.
* Modern (StatusNotifierItem) tray items are hosted over D-Bus by
  `src/tray/sni` and painted in the icon strip left of the XEmbed dock; right
  click maps their `com.canonical.dbusmenu` tree onto the same kit menus. See
  [`TRAY-SNI.md`](./TRAY-SNI.md); `scripts/sni-probe.js` registers a test item
  for diagnostics.
* The bar also answers `org.freedesktop.Notifications` (`src/notify`) and shows
  a toast top-right; the queue works with no bus or with someone else owning
  the name. See [`NOTIFY.md`](./NOTIFY.md) and [`DBUS.md`](./DBUS.md).

## The shader

`src/bar/gpu.js` compiles one WGSL compute shader and dispatches one invocation
per pixel. It draws **everything**: the panel, the load history, the gauge tracks
and level arcs, the provider rings, the underline rects, every glyph and every
SNI icon. The result goes into a storage buffer; wgpu (Vulkan backend) copies it
to a mapped staging buffer and only that readback is touched by JS.

Text is not rasterised per frame. `src/bar/typeface.js` (or `bitmap.js` when the
Nerd Font is missing) hands `src/bar/atlas.js` each glyph's coverage bitmap once;
the atlas is one storage buffer the shader samples per pixel. `src/bar/paint.js`
turns the model into a display list — glyph quads, rects and icon quads — which
`gpu.js` packs into three more storage buffers each frame. The CPU shapes text
and decides where things go; the GPU owns every pixel.

There is no CPU renderer behind it. A runtime without `navigator.gpu` or without
a Vulkan adapter fails loudly (`dominux bar: wgpu unavailable …`) and the bar
exits, because a second rasteriser that draws something slightly different on
the same buffer is a second renderer to keep in sync, not a fallback.

`create_bar` takes the surface as an argument (`{ render, backend }`), which is
what the tests inject; the process-level wiring lives in `src/bar/main.js`.

This split is deliberate. shaderbar does the same: its GLSL pass draws the load
history and gauge circles while the toolkit draws the labels. Here the toolkit is
a few dozen lines of glyph blitting.

## Workspaces and the title

`src/bar/i3.js` is a small i3 IPC client over `$I3SOCK`:

- `GET_WORKSPACES` seeds the strip; `SUBSCRIBE workspace` refreshes it when i3
  reports a change.
- `GET_TREE` and `SUBSCRIBE window` track the focused container's title.
- The socket is polled with `poll(2)` from the frame loop, so it never blocks
  the runtime. A dead socket is closed and retried every three seconds.

Without i3 the strip is simply absent; the rest of the bar works the same.

## Backend

| Backend | When | Cost |
| --- | --- | --- |
| `wgpu` | `navigator.gpu` and a Vulkan adapter exist | field is GPU-side; one readback per frame |

`dominux bar --probe` reports whether the runtime has `navigator.gpu` and which
adapter it found. Nothing silently pretends to use a GPU, and nothing falls back
to a CPU raster.

## Run

```sh
dominux bar                       # top, 24px, full width
dominux bar --position bottom
dominux bar --height 32 --fps 30
dominux bar --probe               # adapter report, then exit
dominux bar --dump-config         # print the default config
```

In a dev checkout:

```sh
jsrex run projects/dominux/tools/dominux.js bar --display :1
```

The window is `_NET_WM_WINDOW_TYPE_DOCK` with `_NET_WM_STRUT` and
`_NET_WM_STRUT_PARTIAL` set to its edge, so i3 reserves the space. It speaks the
raw X11 wire protocol over the native shim: no libX11, no GTK, no layer-shell.

## Config

`~/.config/dominux/bar.json` (written with defaults on the first session):

```json
{
  "version": 2,
  "height": 24,
  "fps": 20,
  "scale": null,
  "width": 0,
  "position": "top",
  "tray": true,
  "dock": true,
  "tray_mode": "auto",
  "dock_width": 96,
  "notifications": true,
  "sni": true,
  "theme": {}
}
```

New files carry `"version": 2`. Configs written before that version without a
`version` field are migrated on load: a legacy `"fps": 0` (the old auto-generated
panel-rate default) becomes the current 20 Hz default, while explicit values such
as `"fps": 30` are kept. To request the panel-driven rate on a current config,
keep `"version": 2` and set `"fps": 0` (or pass `--fps 0` on the CLI).

| Key | Meaning |
| --- | --- |
| `version` | config schema version (`2`); files without it are legacy |
| `height` | strip height in pixels, 8–128 |
| `fps` | animation and redraw rate in Hz; default 20, `0` follows the panel (current-version configs/CLI) |
| `scale` | text scale; `null` follows the height (Nerd Font size 13 at 24 px) |
| `width` | strip width; `0` is the full screen |
| `position` | `top` or `bottom` |
| `tray` | draw the net/bt/energy elements and own the icon dock |
| `dock` | own the XEmbed dock role |
| `tray_mode` | `auto`, `embedded` or `service` |
| `dock_width` | maximum pixels reserved for XEmbed icons (occupied slots only); `0` disables docking |
| `notifications` | own `org.freedesktop.Notifications` and show toasts |
| `sni` | own `org.kde.StatusNotifierWatcher` and draw StatusNotifierItems |
| `theme` | any of `bg`, `panel`, `border`, `accent`, `text`, `dim`, `violet`, `good`, `warn`, `bad`, `neon` as `#rrggbb` |

CLI flags override the file. An unreadable or invalid file logs one line and
falls back to defaults; the bar still starts.

## Session integration

A profile opts in with `"bar": true` (the built-in `dominux` and `minimal`
profiles do; `bare` does not). `dominux session` then:

1. writes `~/.config/dominux/bar.json` if missing,
2. starts `dominux bar --display :N` after the window manager, with
   `LD_LIBRARY_PATH`/`DOMINUX_SHIM` pointing at the installed shim,
3. supervises it (a crash restarts it, bounded like the other session services).

The generated i3 config has **no `bar {}` block**, so i3bar and i3status are not
started at all. i3 manages the dominux window as a dock and reserves the strut.

## Sensors

`src/bar/sensors.js` reads one slice per second:

| Reading | Source |
| --- | --- |
| CPU usage | `/proc/stat` delta |
| memory usage | `/proc/meminfo` (`MemAvailable`) |
| network level | `/proc/net/dev` rx+tx delta |
| temperature | `/sys/class/thermal/thermal_zone0/temp` |
| battery | `/sys/class/power_supply/*/capacity` and `status` |
| user / host | `$USER` and `/proc/sys/kernel/hostname` |

Gauges are distinct circular rings in order CPU, memory and temperature (when
the thermal sensor exists). Each has a dim track, a rounded level arc and a
centred glyph; green, amber or rose by load. The tray and SNI icons share the
same height-proportional inset metric (two thirds of the bar height, rounded to
whole pixels), and XEmbed dock slots pack the scaled dock width evenly.

## Hosting it in the server

The engine is host-agnostic on purpose. A server-hosted bar only needs:

```js
const bar = await create_bar({ width, height })
bar.set_status({ title, workspaces })
await bar.update()                 // once a second
const pixels = await bar.frame(t)  // one BGRA frame
```

`pixels` is the same buffer `PutImage` sends today. Swapping the browser-side
`gpu.js` for the server's own device, or uploading `pixels` into a compositor
image, does not touch the model, the sensors or the overlay.

## Verified

- `tests/bar.test.js`: sensors, config clamping, model, the display list, the
  layout zones, the i3 IPC frame and tree walk, the X11 request bytes.
- `tests/gauge-layout.test.js`: gauge geometry, integer centres, hit discs, the
  track/arc/cap shader, tooltip overlay and clock separation.
- `tests/bar-2.test.js`, `tests/icons.test.js`, `tests/bar-tray-metrics.test.js`:
  session-icon left placement and click routing, icon bounds at HiDPI, dock
  capacity and provider rings.
- `tests/bar-frames.test.js`: 20 Hz default, legacy `fps: 0` migration, history
  sampling, gauge easing, ring depth and Present options.
- Against a headless dominux server on `:19`, a 1280x24 bar, X `GetImage` of the
  window: 384 distinct colours, gauge arcs in `#4ade80`, text in `#22d3ee`,
  `#a78bfa` and `#e7e7f2`.
- A real `dominux session --session minimal --headless` on `:20`: i3 manages
  `"dominux bar"` in its top dock area, the strut reads `0,0,24,0,...,1279`, the
  workspace content rect starts at `y=24`, and no i3bar window exists.
