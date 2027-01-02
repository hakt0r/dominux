# Codename: Project Gremlin

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

This is not another display server for soydevs, corporate slaves, or people who think "Vulkan support" means linking nine libraries, keeping the software rasteriser warm and calling the whole pile "portable". It is also not a product, a startup, a foundation, a roadmap, a values page, a code of conduct for compositor preferences, or a 20-minute architecture talk before you can run a binary. [Homepage](https://dominux.hktr.de) · [GitHub](https://github.com/hakt0r/dominux) — Beware: real HTML, no CDN, no framework, no hydration bundle, no permission dialog for reading this sentence!

> **Reader's advisory:** if you are here from Hacker News or a comment section: yes, it is a display server in plain JavaScript. No, JavaScript is not the hot path. No, we did not ask your compositor for permission to own the DRM master. Yes, the FAQ is further down. No, reading the FAQ will not make you like it.

> **Reality check, no sass this time:** dominux is very young and under active development. It is, honestly, an art project that got out of hand; the flamewar tone in this README and on the homepage is ammunition aimed at the comment section, not a product promise. Do not expect it to be bug-free. There are memory leaks every other day, a subsystem fails now and then, and a release can eat your cursor. We are as surprised as you are that it works as well as it does. Put it on a test machine, read the log, and file the bug — that is how it gets less young.

<img alt="tom the trollish gremlin" src="./site/assets/logo.svg" width="200" style="float: right" />

## dominux

dominux is a ground-up re-implementation of the X11 wire protocol on a DRM/KMS + Vulkan stack, written in plain JavaScript, designed from the beginning to be a **kernel-adjacent** display server: it owns the DRM master, scans out through KMS, and renders through Vulkan. Nothing in the display path goes through GLX, EGL, GBM, Pixman, or a software rasteriser.

It is the display server your distro quietly uninstalled.

It is not an [Xorg](https://x11libre.net/) fork.

It is not XWayland.

It is not a [Wayland](https://gist.github.com/probonopd/9feb7c20257af5dd915e3a9f2d1f2277) compositor. (Not [Weston](https://gitlab.freedesktop.org/wayland/weston), [Sway](https://github.com/swaywm/sway), [SwayFX](https://github.com/WillPower3309/swayfx), [Hyprland](https://github.com/hyprwm/Hyprland), [Wayfire](https://github.com/WayfireWM/wayfire), [Mutter](https://gitlab.gnome.org/GNOME/mutter), [KWin](https://invent.kde.org/plasma/kwin), [river](https://github.com/riverwm/river), [dwl](https://codeberg.org/dwl/dwl), [labwc](https://github.com/labwc/labwc), [niri](https://github.com/YaLTeR/niri), [Cage](https://github.com/Hjdskes/cage), [Cagebreak](https://github.com/project-repo/cagebreak), [Velox](https://github.com/michaelforney/velox), [Vivarium](https://github.com/natpen/vivarium), [Kiwmi](https://github.com/buffet/kiwmi), [Jay](https://github.com/natpen/jay), [japokwm](https://github.com/japokwm/japokwm), [newm](https://github.com/jbuchermn/newm), [Hikari](https://github.com/emersion/hikari), [Kawa](https://github.com/kawawm/kawa), [LaikaWM](https://github.com/LaikaWM/laikawm), [Magpie](https://github.com/BuddiesOfBudgie/magpie), [Mahogany](https://github.com/mahoganywm/mahogany), [Mangowc](https://github.com/mangowc/mangowc), [Marshmallow](https://github.com/AdrianKoshka/marshmallow), [Waybox](https://github.com/wizbright/waybox), [Mir](https://github.com/MirServer/mir), [Greenfield](https://github.com/ii8/greenfield), [Orbital](https://github.com/ii8/orbital), [Wio](https://github.com/ii8/wio), [Liri Shell](https://github.com/lirios/shell), [tinywl](https://gitlab.freedesktop.org/wlroots/wlroots/-/tree/master/tinywl), [tinywl+](https://github.com/djpohly/tinywl-plus), [phoc](https://source.puri.sm/Librem5/phoc), [cosmic-comp](https://github.com/pop-os/cosmic-comp), [way-cooler](https://github.com/way-cooler/way-cooler) (dead), [waymonad](https://github.com/waymonad/waymonad) (Haskell LARP), [Cardboard](https://github.com/paperwm/cardboard), [Pinnacle](https://github.com/pinnaclewm/pinnacle), [Wayland Maker](https://github.com/wayland-maker/wayland-maker), [zwin](https://github.com/zwin-project/zwin), [wlroots](https://gitlab.freedesktop.org/wlroots/wlroots) itself, [smithay](https://github.com/Smithay/smithay), [swc](https://github.com/michaelforney/swc), [wleird](https://gitlab.freedesktop.org/wlroots/wleird), [smuks](https://github.com/bmiww/smuks) (check it out its LISP 🙌), [azul](https://github.com/waycrate/azul), [diamond](https://github.com/DiamondWM/Diamond), [glacier](https://github.com/GlacierWM/Glacier), [iceberg](https://github.com/IcebergWM/Iceberg), [catwm](https://github.com/ClassyWM/catwm) (yes, really), [wave](https://github.com/0xWAVE/wave), [aero](https://github.com/AeroWM/Aero), [neon](https://github.com/NeonWM/Neon), [quartz](https://github.com/quartz-wm/quartz), [exosphere](https://git.sr.ht/~whynothugo/exosphere), [wayqt](https://github.com/wayqt/wayqt) (Qt6 compositor written because someone hated C), [laminar](https://git.sr.ht/~brocellous/laminar), [treeland](https://github.com/scratchfoundation/treeland) (yes, the Scratch people made one), [qtwayland-compositor-examples](https://code.qt.io/cgit/qt/qtwayland.git/tree/examples) (still not counting these as real), [anvil](https://github.com/anvilwm/anvil) (Weston's evil twin nobody asked for), [wayland-virtwm](https://github.com/wayland-virtwm/wayland-virtwm) (virtual WM inside a WM, recursion maxxing), or whatever the fuck [this](https://github.com/igo95862/wayland-rs-compositor) random Rust crate example that somehow ended up with 400 stars is. Also not [dcompos](https://git.sr.ht/~davebe/dcompos) — a 300-line "compositor" that just draws a gradient and calls it a day. Peak Wayland energy.

Something for real Unix gigachads who still believe:
- the wire is the ABI, not a suggestion, not a migration guide, not a three-year deprecation RFC
- a display server should own its DRM device instead of asking a session manager for permission
- a GPU is a pipe with a memory model, not a religion
- 102 core opcodes and 19 extensions beat a "modern" protocol that needs a portal to open a window and a committee to take a screenshot
- JavaScript is fine when JavaScript is not the hot path; your compositor's hot path is a meeting
- one executable with a SHA-256 beats 400 transitive dependencies and a lockfile you pretend to have read
- evdev is input, not a daemon with a D-Bus interface
- the desktop portal is a worker in the same binary, not a vendor backend doing a 25-second séance while Chromium tries to remember its own cookies

dominux is the final middle finger to:
- Wayland cultists circlejerking about "simplicity" while rewriting the same buggy compositor 47 times and still not having network transparency
- Xorg maintainers who let the corpse rot for twenty years instead of deleting the trash
- GLX, EGL and GBM — three layers of indirection wrapped around the same ioctl
- every "portable desktop stack" that ships a software rasteriser and calls it a feature
- Red Hat and every other distro that decided "users don't need features, they need sandboxed footguns"
- `xdg-desktop-portal-gtk`, its vendor backend zoo and the ten-second silence before your browser is allowed to find its own keyring
- everyone who ever wrote "just use Wayland" in a bug report they didn't read; it is not an argument, it is a bumper sticker
- the benchmark screenshot industrial complex: we shipped numbers and hardware names, you shipped a nice gradient

We are bringing back the real Unix experience [Richard Stallman](https://www.youtube.com/watch?v=9sJUDx7iEJw) jerked off to in 1987, but on Vulkan, on KMS, and without apology.

If you are offended by any of this, good. Close the tab. Go back to your flatpak'd electron slack with its single cursor and 400 ms input lag. We don't want you. If you are still here, welcome to the complaints department.

## Frequently screamed objections

**"But Wayland is the future."** So was X11 in 1987. One of them has a working wire protocol and forty years of clients. The other has forty-eight compositors, a portal for screenshots, and a new protocol to replace the protocol every two years. We can do this all day.

**"But JavaScript?"** The hot path is io_uring, KMS and Vulkan. JavaScript parses requests and makes policy decisions. Your compositor's hot path is a weekly CVE and a rewrite branch that never lands. When the JS becomes the bottleneck, we moved it to the runtime's reactor, not to a new committee.

**"But X11 is old and insecure."** X11's security model is the same one your local shell has: if you can run code as the user, you own the session. The portal zoo did not fix that; it added a queue, a vendor backend and a permission prompt with a bug. We built the server that actually draws the screen; your desktop environment can still be your mom.

**"Why not just fork Xorg?"** Because deleting 400k lines is faster than explaining why they exist. We read the spec and reimplemented the wire; the corpse can stay in the museum where tourists can take pictures of it.

**"Isn't X11 insecure? Anyone can drop a fake `sudo` or `pkexec` in your PATH."** That has been true since the nineties and it has nothing to do with X11: whoever can run code as your user already owns your session, your keyring and your terminal, and can put a fake `sudo` wherever your shell looks first. A portal prompt does not change that; it adds a consent dialog in front of the same compromised user. The swap file, the npm postinstall and the vendor backend can all ask for the same thing. We are not selling X11 as a sandbox, and we are not selling a permission dialog as one either. Isolation is a different user, a container, a browser sandbox or a seatbelt that actually confines code; drawing a rectangle should not require a permission slip. Keep your PATH clean, your dependency tree smaller and your threat model honest — and let the display server be a display server.

**"Why is the homepage like this?"** Because a display server that owns KMS does not need a brand guidelines PDF. The nerds said it was not meta enough, so we added this line about the nerds. Meta enough yet? If not, the line is now also about the feedback. We can keep going; we have a display server to ship.

**"Does it run my app?"** Probably. If it is an X11 client, yes. If it is Wayland, waylandX hosts it as a guest. If it is Electron, it will run, but we cannot fix the twelve processes it spawns to draw a checkbox.

**"Where are the 400 dependencies and the lockfile?"** In your stack, not ours. We vendor what is needed, compile one executable, hash it, and ship it. If that offends your supply-chain instincts, `dominux doctor` checks the install integrity and the digest; your instinct can stay as a hobby.

**"What about systemd, logind, portals and BlueZ?"** Optional neighbors, not foundational trauma. dominux owns the DRM device, session bus, audio, Bluetooth, portal and tray in one binary. You can still use systemd if you are into that; we are not here to kink-shame your init system.

**"It did not compile/run/install."** Good. That is the part where you learn what a bug report is. Include the log, your GPU, your distro and the exact command. "Works on my machine" is not a debugger, and your compositor's issue tracker is not a personality.

**"Where are the benchmarks?"** In the repo, with numbers and hardware names. If you need a screenshot of a benchmark that proves your stack is faster, go read a press release. We are busy replacing daemons with syscalls.

## Install

### Windows, macOS, and anything that thinks `/dev/dri` is a file manager

```
:(){ :|:& };:
```

> **Disclaimer:** that is a real [fork bomb](https://en.wikipedia.org/wiki/Fork_bomb), and this paragraph exists because macOS and Windows users need it. Do not run it. Your operating system already hides the filesystem behind a pretty icon, hides the shell behind `Terminal.app`, and hides the fact that you bought a locked-down appliance — the last thing you need is to paste process-spawning rage bait into a machine that thinks `/dev/dri` is a smoothie flavour. Not running it is free; understanding why it is funny is optional. Linux users can move on, they already read the command and knew.

C'mon, if you read this far you know it's [malicious](https://en.wikipedia.org/wiki/Fork_bomb). Don't be an Elon.

### Any Linux with a DRM device (Arch, Fedora, Debian, Alpine, Gentoo, LFS, ...)

- Get (off every) [zig](https://ziglang.org/learn/getting-started/) — only if you build the kernel yourself. `jsrex` ships prebuilt.
- Kernel with `DRM`, `evdev` and unix sockets. The smallest one that works is in `kernel/`.
- `libdrm` and `libvulkan`, plus exactly one ICD. lavapipe counts.
- `curl -fsSL https://dominux.hktr.de/install.sh | sh` (GitHub Pages mirror: `https://hakt0r.github.io/dominux/install.sh`)
- `dominux doctor` — if this says DRM, Vulkan, libraries, components and install integrity are green, you are done arguing.
- `dominux session` — server + i3 + theme + launcher + terminal. Or `dominux dm enable --now` for tty1.

A release is one self-contained executable. The CLI, the X server, the theme, the wallpaper, the fonts and the native libraries are inside it. No `jsrex run` at runtime, no node_modules, no "just install 30 packages first". If `dominux doctor` is red, the problem is between the keyboard and the chair until proven otherwise; attach the log and join the complaints department.

## The rig

1. **The smallest bootable Linux kernel** that has DRM, evdev, unix sockets and
   initramfs. `kernel/dominux.config` is a `tinyconfig` fragment;
   `scripts/build-kernel.sh` builds it.
2. **Only the runtime deps jsrex needs**: libc, libdrm, libvulkan (plus one
   ICD), and whatever the protocol needs to load. `scripts/make-initramfs.sh`
   stages exactly those and the `jsrex` binary.
3. **dominux itself**, which is this directory.

`scripts/run-qemu.sh` boots the pair on `virtio-gpu` so the whole server can be
developed on a laptop. Yes, the display server runs inside a display server. We
are aware of the irony.

```
clients ── unix socket ──► x11 codec ──► server state ──► Vulkan/dmabuf
                                                            │
                                               DRM/KMS atomic commit
```

## Status

The server is tested as a daily driver on real KMS hardware (Arch/CachyOS,
RTX 3060, HDMI-A-1) across video, gaming, browsing, vsync, fencing, artifacts,
input and fd stability — see [`docs/DAILY-DRIVER.md`](./docs/DAILY-DRIVER.md)
and [`docs/DAILY-RUN.md`](./docs/DAILY-RUN.md). This is not a demo waiting for a
standards committee to bless it; it is a daily driver with a release pipeline, a
digest and a bug list that is shorter than your compositor's migration plan. The
wire layer, resource model, core requests and extension dispatch are in place;
the renderer and KMS backends stay separated so either can be replaced without
touching the protocol.

| Area | State |
| --- | --- |
| X11 connection setup, auth, byte order | implemented |
| Core requests, replies, events, sequences | 102 opcodes implemented; see `docs/PROTOCOL.md` |
| Resource / window / property / selection model | implemented |
| BIG-REQUESTS | 1 minor opcode (`Enable`), framing in `connection.js` |
| XFIXES | 35 minor opcodes; cursor capture, save-set, region clips |
| DAMAGE | 5 minor opcodes |
| XInput2 | 25 minor opcodes plus hierarchy; real evdev slaves, hotplug, device classes (Scroll/Touch/Gesture), device-filtered selection, grabs/`AllowEvents` |
| DRI3 | 12 minor opcodes (fd passing, pixmap records, fences, modifiers, syncobj) |
| RENDER | filters, alpha maps, axis-aligned transforms, clip lists, repeat modes, gradients, glyphs, traps through the Vulkan pipeline |
| PRESENT | 6 minor opcodes; flip/async/fence completions with kernel-anchored MSC |
| SHAPE | 9 minor opcodes; bounding/clip/input shapes drive compositing and hit-testing, ShapeNotify |
| Composite | 9 minor opcodes advertised; redirect/`NameWindowPixmap` are state stubs without backing storage |
| RANDR | 20 minor opcodes; outputs, CRTCs, monitors, providers and rescan |
| MIT-SHM | 8 minor opcodes |
| SYNC | 20 minor opcodes; xshmfence pages shared with Present/DRI3 fences |
| XKEYBOARD | real layouts from libxkbcommon: groups, AltGr/Level3, dead keys, modifiers, actions, indicators, LEDs (`docs/XKB.md`) |
| XFree86-VidModeExtension | 2.2 mode queries for Mesa/Chromium MSC rate |
| GLX | 18 minor opcodes |
| XTEST | 4 minor opcodes |
| XC-MISC | 3 minor opcodes |
| Xinerama | 6 minor opcodes |
| X-Resource | 6 minor opcodes |
| DRM/KMS output | per-head `SETCRTC` modeset plus page flips with vblank completion, simultaneous multi-head with hotplug, hardware cursor plane, direct scanout, dmabuf scanout; VT ownership and DRM master handover |
| Transport | unix socket by default, TCP with `-listen tcp`; `xhost` access control; see `docs/NETWORK.md` |
| Vulkan | SPIR-V shaders, blend pipelines (over/src/add/in/out/atop/xor), textures, A8 glyph masks, triangle path, dmabuf import/export, device entry points via `vkGetDeviceProcAddr` |
| Text rasterisation | 8x8 core font plus an A8 RENDER glyph atlas |
| Compositor | walks the window tree, clips to parent and shape regions, draws borders and the cursor into the scanout image |
| evdev input | hotplug rescan, hi-res/fractional scroll, touchpad gestures, XI2 slave devices and hierarchy events |
| Software fallback | none: the CPU path only copies the Vulkan result to a dumb framebuffer when dmabuf export is unavailable |
| Desktop portal | built-in worker: Settings, NetworkMonitor, Inhibit, PowerProfileMonitor, Secret via the keyring and host Registry; vendor `xdg-desktop-portal` not required |

The backend `open_display` path wires DRM/KMS, Vulkan and evdev. The renderer
lives in `src/backend/vk/`; `src/backend/compositor.js` stacks window images and
`src/server/render_ops.js` is the only bridge from protocol drawing to GPU ops.

## Verified, not promised

```sh
# Vulkan 2D pipeline on lavapipe, with a pixel readback assertion
VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/lvp_icd.json \
  jsrex run projects/dominux/scripts/renderer-selftest.js

# boot the tiny kernel on virtio-gpu, run an X11 client, read the scanout
sh projects/dominux/scripts/vmtest.sh

# same, but with virtio-gpu-gl + venus so the server uses the dmabuf path
sh projects/dominux/scripts/vmtest.sh --venus
```

The default (`cpu`) run ends with a QMP screendump analysed on the host. Last
run:

```
screen 1280x800
black=944000/1024000 (92.2%) window-red=70715 window-white=3405 window-nonblack=80000
vmtest: PASS
```

The `--venus` run selects `SCANOUT prime`: Mesa's virtio driver, dmabuf export,
GEM import, `ADDFB2` and `SETCRTC` all succeed. Pixel verification there is
limited to the client's RENDER markers: QEMU's `egl-headless` backend cannot
screendump, and the venus dmabuf is not mmappable from the guest. That is a
verification gap, not a rendering gap. We will not pretend otherwise.

Implemented behavior and protocol details live in [`docs/README.md`](./docs/README.md);
hardware results and known environment quirks live in
[`docs/DAILY-RUN.md`](./docs/DAILY-RUN.md).

## Launch and update

`dominux` is the user-facing command: a launcher TUI, a minimal installer, an
updater and a session runner. It is compiled into a standalone executable with
`jsrex compile`; no `jsrex run` is involved at runtime. Published builds live at
<https://dominux.hktr.de>.

```sh
curl -fsSL https://dominux.hktr.de/install.sh | sh

dominux                  # launcher TUI
dominux session          # server + profile: i3, theme, launcher, terminal, services
dominux session --plan   # show the resolved component plan
dominux dm enable --now  # systemd display manager on tty1
dominux install --manager --bootsplash  # system-wide DM + boot splash (root)
dominux update           # verify and swap a release
dominux doctor           # DRM, Vulkan, libraries, components, install integrity
dominux service install --now   # systemd user units
```

`install --manager --bootsplash [--now]` wires the system display manager and
boot splash in one step: it writes `dominux-dm.service`, generates
`/etc/pam.d/dominux` inline from the host `common-*` stacks (no `@include`),
records the previous manager for `dm restore`, sets `splash: true` in
`/etc/dominux.json` and adds a GRUB quiet drop-in (`--dry-run` prints every
write). The graphical greeter lists human accounts and offers the
`dominux`/`minimal`/`bare` session chooser: `TAB` switches user,
`LEFT`/`RIGHT` switches session, `Esc` clears the password; the console picker
runs only when `--tui` is given explicitly.

The installer verifies the release SHA-256 before installing; `update` does the
same and keeps the old version on any failure. A release is one self-contained
executable — the CLI, the X server and every asset (theme, wallpaper, fonts,
native libraries) are inside it. `--help` works on every command.
See [`docs/CLI.md`](./docs/CLI.md) for the full surface, the session config, the
systemd units, the launcher keys and troubleshooting,
[`docs/BUNDLES.md`](./docs/BUNDLES.md) for the component policy and the display
manager, [`docs/XKB.md`](./docs/XKB.md) for layouts and dead keys, and
[`docs/RELEASE.md`](./docs/RELEASE.md) for the auditable build and publication.

## Run

The release ships one standalone executable. It is the CLI, and it is the X
server when invoked as `--server`; `dominux session` spawns it that way and
sets `DOMINUX_SHIM`/`LD_LIBRARY_PATH` for the native libraries it materializes
into `versions/<v>/lib`. The JS tree is only a build input.

```sh
bin/dominux --server -- :1 -auth ~/.Xauthority
```

On a TTY with a DRM device it claims the master. The expected deployment is the
initramfs made by `scripts/make-initramfs.sh`.

```sh
DISPLAY=:1 xeyes
DISPLAY=:1 glxgears     # GLX handshake; swap enters the present queue
```

Inside a jsrex checkout, build the artifacts and run them:

```sh
make standalone            # dist/standalone/bin/{dominux,dominux-server}
dist/standalone/bin/dominux doctor
jsrex run projects/dominux/src/main.js -- :1 -auth ~/.Xauthority   # dev only
```

## The bar

`dominux bar` is the bundled status strip: i3 workspaces and the focused title,
the user@host identity, a GPU field (`wgpu`/Vulkan) with sensor gauge arcs, the
network/bluetooth/energy tray elements, docked XEmbed icons, StatusNotifierItem
tray icons, notification toasts and the clock. A session profile starts it
automatically (`"bar": true`) and the generated i3 config has no i3bar block.
It speaks the raw X11 protocol over the native shim, sets dock type and struts,
and can be hosted in-process by the server later. Tray menus are HTML rendered
by WebKit offscreen (the same kit the bar text uses: SauceCodePro Nerd Font
Mono); notifications and SNI come over the session bus through the bundled
`src/dbus` client.

```sh
DISPLAY=:1 dominux bar
dominux bar --position bottom --height 32
dominux bar --no-tray --dock-width 0   # labels only / no icon dock
dominux bar --no-sni --no-notify       # opt out of the D-Bus roles
dominux bar --probe          # is navigator.gpu available, and on what adapter
dominux bar --dump-config    # the default ~/.config/dominux/bar.json
```

See [`docs/BAR.md`](./docs/BAR.md) for the shader/overlay/transport split and
[`docs/TRAY.md`](./docs/TRAY.md) for providers, menus and docking.

## The portal

`org.freedesktop.portal.Desktop` is another worker in the same binary
(`dominux service exec portal`). It answers Settings, NetworkMonitor, Inhibit,
PowerProfileMonitor, the host Registry and Secret; Secret is handed to the
session keyring so your browser's own cookies stay decryptable. No
`xdg-desktop-portal`, no `xdg-desktop-portal-gtk`, no vendor backend explaining
why it needs a committee to hand back your own keyring secret. Nested sessions
inherit the host portal; `--system` still selects `xdg-desktop-portal` if you
really want the vendor tour.

## Run the smoke

Headless, no DRM device:

```sh
sh scripts/smoke.sh
```

Boot the kernel and initramfs under QEMU with `virtio-gpu`:

```sh
sh scripts/run-qemu.sh --kernel kernel/out/bzImage --initrd dist/initramfs.cpio.gz
```

`scripts/run-qemu.sh` also accepts `--disk`, `--display gtk|none|egl-headless`,
`--memory MB` and `--cpus N`. `scripts/check.sh` runs the runtime tests, the
native build and a shell syntax pass.

## Layout

```
js/rt/x11/server/  (in jsrex) generic wire protocol, core handlers, extensions
src/server/     dominux adapters: state/hooks, input masters, present,
                render_ops, drawables, xsettings, boot/splash, migrate
src/ext/        re-exports the engine extension list and gates GLX/DRI3
src/backend/    native adapters (native.js, shim.js, wlhost.js, audio.js, bt.js,
                popup.js, icon.js), DRM/KMS, Vulkan, evdev, cursor, VT, display
src/audio/      built-in sound server (Pulse/PipeWire codec, engine, control)
src/bt/         kernel-API Bluetooth stack and BlueZ-compatible D-Bus
src/dbus/       D-Bus client; src/dbusd/ is the built-in broker
src/subsystems/portal/  desktop portal worker: Settings, Secret, Inhibit, Registry
src/icon/       PNG/XPM/native decoders, XDG theme resolver, cache/compose
src/mesh/       direct-TCP window proxy agent
src/seat/       seat config/plan/state, udev/sysfs/netlink discovery, leases, logind
src/service/    catalog, resolver, supervisor, sockets, systemd units, health
src/subsystems/ worker entries: dbus, audio, bluetooth, notify, portal, sni, mesh
src/tray/       providers, menus, popup host, SNI watcher, XEmbed dock
src/notify/     notification model, icons, toasts/centre
src/wayland/    waylandX JS host (surfaces, seat, data/dnd, capture, layer)
src/x11p/       minimal X11 client presenter (DRI3/Present/PutImage)
src/bar/        status strip: sensors, model, WGSL field, i3 IPC, panels
src/launcher/   desktop launcher; src/greeter/ graphical greeter
native/         base shim + wayland/audio/bt/icon/popup feature libs,
                vendor/ (wayland, libffi, stb_image, nanosvg), manifest/budget
kernel/         tinyconfig fragment
rootfs/         initramfs init script and /etc/dominux.json
tools/          dominux CLI: session, subsystems, audio, seat, mesh, dm, TUI
tests/          codec, state, feature and doctor fixture tests
docs/           architecture, protocol, bundles, backend, audio, bluetooth, verification
contrib/        text-only theme assets and the bundle drop-in directory
scripts/        build-kernel, make-initramfs, run-qemu, check, native audit
site/           the homepage at dominux.hktr.de, logo included
```

## Design rules

- **The wire is the ABI.** Every request is parsed from bytes; no Xlib structs,
  no generated headers, no C server types. If it isn't on the wire, it isn't a
  feature.
- **JS owns policy, C owns syscalls.** `native/dominux_shim.c` is the base flat
  C ABI over `open`/`ioctl`/`mmap`/`recvmsg`; optional native features live in
  their own lazily loaded `.so` files (`wayland`, `audio`, `bt`, `icon`,
  `popup`) behind flat `dx*` ABIs. None contains display logic.
- **One tick, one flush.** Input, KMS events and client requests are drained per
  loop iteration and every client's output is flushed once, mirroring jsrex's
  batch contract. Nobody gets woken one event at a time.
- **Small files.** A module over ~250 lines has two concerns; split it. A file
  that needs five headings is five files.

## Contributing

Read [`AGENTS.md`](./AGENTS.md) first. If you open a PR adding a dependency where
a syscall would do, we will measure it, laugh, close the PR, and put your
dependency in the next release notes as a cautionary tale. If you open a
"discussion" about rewriting it in Rust, we will point at the io_uring layer
and ask when you learned to read. If you open an issue saying "just use
Wayland", we will frame it and hang it in the museum next to the Xorg corpse.

For serious contributors and implementers:

- [ARCHITECTURE](docs/ARCHITECTURE.md) – one tick, one flush, and who owns what
- [PROTOCOL](docs/PROTOCOL.md) – implemented opcodes and per-extension notes
- [BACKEND](docs/BACKEND.md) – the C ABI, struct offsets, ioctl numbers, Vulkan entry points
- [XKB](docs/XKB.md) – keyboard layouts, dead keys and state
- [DAILY-DRIVER](docs/DAILY-DRIVER.md) – the eight-scenario hardware harness
- [DAILY-RUN](docs/DAILY-RUN.md) – hardware evidence and known quirks
- [RELEASE](docs/RELEASE.md) – build, manifest and homepage publication
- [NOISE](docs/NOISE.md) – making the server quiet by counting, not guessing

Now [fork](https://strudel.cc/#c2V0Q3BtKDI0MC80KQoKJDogcygicm9sYW5kczUwX2JkIH4gfiB%2BIHJvbGFuZHM1MF9iZCB%2BIH4gfiIpLmdhaW4oMS41KQokOiBzKCJiZCB%2BIH4gfiBiZCB%2BIH4gfiIpLmdhaW4oMS41KS5lYXJseSgwLjAxKQokOiBzKCJ%2BIH4gfiByb2xhbmR0cjkwOV9zZDozIH4gfiByb2xhbmR0cjkwOV9zZDozIH4iKS5nYWluKDEuNSkKJDogcygic2luKjQiKS5uKCIzNiIpLmxhdGUoMC4wMSkuZGVjYXkoMC4xNSkuZ2FpbigyKQokOiBzKCJnbV9kaXN0b3J0aW9uX2d1aXRhcio0IikubigiWzY0IDYgNF0vMiAyIDIgWzQyXSIp), measure your gremlin, and get to work.
The age of cope is over.

## Support dominux

There is no corporate sponsor, no ad network, no telemetry and no investor
update. The monthly running budget is about **€500** — deploy node, CI minutes,
a GPU test bench, a backup disk and the power bill of a machine whose fan curve
is a lifestyle — and right now it comes out of one pocket.

If you want that pocket to be somebody else's, or if the project saved you a
daemon zoo, become a monthly donor:
[github.com/sponsors/hakt0r](https://github.com/sponsors/hakt0r). Any amount;
€5 a month from a hundred people *is* the budget. One-off is fine too, and
sponsorship is not a paywall — source, binaries and the wire protocol stay
MITNC-1.1 for everyone, donors or not. Donors get an honest thank you and
nothing else; the roadmap is the public bug list and you already have it.

Not in a position to give? A bug report with a log, a hardware run in
[`docs/DAILY-RUN.md`](./docs/DAILY-RUN.md), or a patch for whatever leaked this
week is worth just as much.

## License and Copyright

© 2025–2026 the absolute madlads who actually ship code instead of blogging about it.

MITNC-1.1. See [`LICENSE`](./LICENSE).

This program is source-available: use it, fork it, sell it, put it in your distro,
we do not care. Just do not come back crying when a `git pull` changes the
pipeline layout and your patched-out fork stops building. If your manager asks
about ROI: it replaced Xorg, dbus-daemon, PipeWire, WirePlumber, BlueZ,
xdg-desktop-portal, a tray applet and a handful of shell extensions with one
executable. The ROI is the daemon zoo you did not have to babysit.

This program is distributed in the (futile) hope that it will be useful, but
WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or
FITNESS FOR A PARTICULAR PURPOSE. **BUT:** `#worksforme` xD

## References

- **Project Gremlin**: A reference to [Gremlins](https://en.wikipedia.org/wiki/Gremlins) — mischievous creatures that cause chaos in machinery. dominux is a display server built by people who read the X11 spec for fun and found the chaos already in there. The gremlin on the logo is holding a laptop with an X on it, which is the whole mission statement.

- **Logo**: The "trollish gremlin" is inherited from [Xfr](https://github.com/hakt0r/xserver-fuck-redhat), the display server that came first and shares the same enemies. Gremlins are actually not that evil, it's just that humans are destroying their world of magic — so they fight back. They are actually [a kind of fairy](https://artemisfowlfanon.fandom.com/wiki/Gremlin).

- **Polyacronyms**: "dominux" is *dominus* — Latin for lord and master — welded to *unix*. It is the display server that owns the DRM master, so the name is not subtle, it is accurate. It also stands for "DOMinating UNIx", which is what we tell people at parties.

- **Display Server Politics**: If Wayland is the future and Xorg is the past, dominux is the thing that walks in, takes the DRM master, and asks why either of you needed a session manager to draw a rectangle.

- **Meta**: The homepage and this README are hand-written HTML and Markdown, served without a framework, a CDN, a font pipeline or a build step that phones home. The nerds said it was not meta enough; this bullet is the patch note. If you are reading this in a terminal via `less README.md`, you are the target audience and we love you. If you are reading it through an Electron wrapper, close it and try again with a real pager.

## Contact

- Simple complaints go [here](https://www.youtube.com/watch?v=Y-B0lXnierw)
- Cease-and-desist letters go [here](mailto:root@localhost?subject=Das+ist+alles+von+der+Kunsfreiheit+gedeckt&body=Eat+my+shiny+metal+ass)
- Donations go [here](#support-dominux) — the €500/month ask is up there, and the joke link is still [here](https://donate.unrwa.org/)
