# dominux usability pass — 2026-12-28

Manual, hands-on QA of the 0.11.9 feature round on a real headless session.
Every feature was driven through its user surface (not only unit tests), and
every bug below was found here, fixed, and re-checked before the screenshots
in `site/assets/features/` were captured.

## Rig

- Host: `host3` — AMD Ryzen 9 9950X3D (32 threads), Linux 7.3.8, Debian
  siduction, 7.3.8-1-siduction-amd64.
- Session: `dominus session --headless --display :21 --dbus=builtin --builtin
  --wayland` on a 1280x800 headless server, with i3, dominux bar, launcher
  daemon and the built-in session bus, audio and waylandX host.
- Real host devices: 7 ALSA sinks / 9 sources / 9 cards and a live `hci0`
  Bluetooth adapter (`host3`).
- Artifacts: `site/assets/features/*.webp` + `manifest.json`; full-size masters
  in `projects/dominux/build/shots/final/` (local test output, not shipped).

## Verdicts by feature

| Feature | Snappy | Solid | Polished | Verdict |
| --- | --- | --- | --- | --- |
| X11 desktop / i3 / bar | Good — bar redraws at frame rate; i3 and apps map in well under a second | Solid after fixes; no crash across repeated session restarts | Clean dark theme, crisp 10–11pt terminal, wallpaper wordmark centered; floating windows and bar title are coherent | **Ship** |
| Builtin D-Bus | `busctl`, `gdbus`, `notify-send` reply in milliseconds | Found and fixed an AUTH handshake mismatch that broke libdbus apps; after fix notifications, gdbus and libdbus name lookup work | ServiceManager, notification toast and marquee are coherent; the bus still logs duplicate host service-file notices at info level | **Ship** |
| Builtin sound server | Status, devices, volume and tray mixer react instantly; audio tick no longer busy-loops | Fixed audio worker yielding so the runtime watchdog no longer reports a stalled loop; no xruns during the session | Audio panel is one of the cleanest surfaces: input/output, device count, mute toggles, status footer | **Ship** |
| Builtin Bluetooth | Panel opens instantly; adapter power and connected HID device render immediately | Host adapter enumerated `hci0`; panel showed on/discoverable and the connected `gear/lodeck0/202` keyboard at 100% | Terminal + panel pair is readable; pairing/audio device flows still need the hardware matrix on host2 | **Ship (UI), hardware matrix pending** |
| Tray (SNI + dbusmenu + XEmbed) | Icon appears promptly after registration; context menu opens in ~250 ms | Fixed three real defects: popup library symbol/load failures, bar defaulting to service mode with no workers, and SNI state only updating on sensor ticks | Menu matches the audio/Bluetooth panel style; title/tooltip and focus work | **Ship** |
| waylandX | Wayland Thunar maps beside the X11 terminal without a restart | Real GTK3 Wayland client rendered and was managed by i3 in the same session; socket cleanly created and removed | Client-side decorations, window title and bar title behave like native X11 windows | **Ship** |
| Multiseat / multicursor / multiuser | `seat list` / `seat plan` answer immediately | Plan resolves cards, VT mode, display and per-seat cookie paths; logind/KMS-lease acceptance still needs two-user hardware run | Output is legible; no GUI seat switcher exists yet (CLI + DM plan only) | **Ship (backend + CLI)** |
| Mesh | Status and config respond quickly with the agent running | Loopback listener bound; share/view/retarget control paths present; peer transfer remains to be validated on two hosts | `mesh status` and JSON config are tidy; the "connect two machines" story is still CLI-only | **Pilot / pilot-ready** |
| Launcher | Opens and filters instantly | Works with desktop entries; uses host `.desktop` database, so the list is broad rather than curated | Themed rofi chrome matches site palette; a narrower default scope would feel more product-like | **Acceptable** |

## Defects found and fixed during the pass

1. **Popup tray/audio menus dead on a fresh build.** `dx_popup_show` lacked a
   `DX_EXPORT` declaration in `native/popup/popup.h`, so the symbol was hidden
   and every menu open failed with `cannot resolve dx_popup_show`.
2. **Popup library load threw before reporting an error.** `src/backend/native.js`
   used `noop` without defining it in the cleanup path; fixed with a named
   no-op.
3. **Default session ran the bar in service mode without tray workers.**
   `tray_mode_of()` inferred service mode from any runtime dir, while the
   default profile starts no separate notify/SNI units, leaving the default
   session with no notifications, SNI items or XEmbed dock. The bar now stays
   embedded unless service workers or explicit controls are configured.
4. **SNI icons waited for the sensor/provider tick and an X event.** Icon sync
   ran inside the `sensors_busy` guard and the main loop pumped D-Bus with a
   zero timeout, so a fresh SNI item kept its fallback state until a click.
   Icon sync now runs every loop and the bus pump waits 2 ms, so registrations
   settle and menus open immediately.
5. **libdbus clients failed the built-in bus auth.** Empty `AUTH EXTERNAL`
   was answered with `OK <guid>` instead of the standard `DATA` challenge,
   breaking `notify-send`, `gdbus` and `gnome-keyring` with "In WaitingForData:
   unexpected response". The server now always replies `DATA` and completes
   after `DATA`; `dbusd-auth` tests updated accordingly.
6. **Audio worker watchdog spam and steady CPU burn.** The audio loop yielded
   only resolved promises around a blocking shim poll, so the runtime never
   regained its main loop and logged `main loop stalled` every 5 s (~3% CPU).
   A zero-delay yield per tick restores the heartbeat with no audible latency
   change.

## Honest rough edges not blocking ship

- Headless sessions default to 1280x800; a real release shot should still be
  taken on the host2 1920x1080 KMS display.
- Rofi launcher exposes the host application list; a dominux-only profile or
  curated default would read better to a new user.
- Thunar's dark theme is driven by `GTK_THEME` in the session environment, not
  a distro-wide theme; some columns clip at 1280 wide.
- The Bluetooth tray panel reflects the host BlueZ/adapter status; the builtin
  Bluetooth service is opt-in (`bluetooth` disabled in the default profile).
- Mesh is ready to demo on loopback/SSH, but moving a window between two real
  hosts still needs the two-machine matrix run.
