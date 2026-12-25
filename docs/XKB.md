# XKB / keyboard layouts

dominux compiles the requested XKB layout with libxkbcommon at startup and
publishes that real map through the core keyboard requests and the XKEYBOARD
extension (GetMap, GetNames, GetCompatMap, GetIndicatorMap, SetMap,
SetCompatMap, controls and indicators). The server keeps a synchronous JS
state machine built from the extracted model so key delivery never blocks on
FFI; the native `xkb_state` is retained for asynchronous probes and diagnostics.
If libxkbcommon or the native shim is missing, the builtin US model is used.

## Configuration

Layout selection precedence:

1. CLI flags: `-xkb-rules -xkb-model -xkb-layout -xkb-variant -xkb-options`
2. `/etc/dominux.json` fields `xkbRules`/`xkbModel`/`xkbLayout`/`xkbVariant`/
   `xkbOptions` or `xkb: { rules, model, layout, variant, options }`
3. `XKB_DEFAULT_{RULES,MODEL,LAYOUT,VARIANT,OPTIONS}`
4. `/etc/default/keyboard` (`XKBRULES`, `XKBMODEL`, `XKBLAYOUT`, `XKBVARIANT`,
   `XKBOPTIONS`)
5. `evdev` / `pc105` / `us` / empty variant and options

Example for host2 (`/etc/default/keyboard` already has `de`/`deadacute`):

```sh
dominux --server -xkb-rules evdev -xkb-model pc105 -xkb-layout de -xkb-variant deadacute :1
```

The live model is used by core `GetKeyboardMapping` (four or more columns),
XKB `GetMap`/`GetNames`/`GetCompatMap`/indicator requests, modifier/group
state and StateNotify, keyboard LEDs (Caps/Num/Scroll through evdev), the
Wayland keymap, and the launcher/greeter/askpass/splash text inputs (Shift and
Mod5 level selection plus dead-key composition).

## Live X11 verification probe

`projects/dominux/scripts/xkbprobe.c` (wrapped by `xkbprobe.sh`) connects with
libxkbcommon-x11, requests the extension, compiles the server keymap with
`xkb_x11_keymap_new_from_device`, and checks `de`/`deadacute` symbols
(ä/ö/ü/ß/€/dead_acute), ISO_Level3_Shift→€, Shift, and Caps Lock.

```sh
sh projects/dominux/scripts/xkbprobe.sh :55
```

Against a headless dominux for a quick host check:

```sh
./target/release/jsrex run projects/dominux/src/main.js -- \
  --server -headless -noauth -nosplash -xkb-layout de -xkb-variant deadacute :55
sh projects/dominux/scripts/xkbprobe.sh :55
```

For host2 (stop greetd first, start the test server as root, then restore
greetd; never leave the test server running and use
`pgrep -f "[d]ominux --server" | xargs -r kill -9`):

```sh
ssh root@host2 'setsid /home/lea/.local/bin/dominux --server -noauth \
  -card /dev/dri/card1 -nosplash -xkb-layout de -xkb-variant deadacute :1 \
  >/tmp/dominux-xkb.log 2>&1 < /dev/null & sleep 1.5; chmod 666 /tmp/.X11-unix/X1'
cc -O2 -o /tmp/xkbprobe projects/dominux/scripts/xkbprobe.c \
  -lxkbcommon-x11 -lxkbcommon -lxcb
/tmp/xkbprobe :1
```

Limits: `GetKbdByName` remains a clean not-found reply, so `setxkbmap` style
runtime layout changes are not supported yet; use the configuration precedence
above (restart the server) or XKB `SetMap`/`SetCompatMap`/`SetControls` uploads.
Multi-group layouts configured with `-xkb-layout de,us` switch groups through
the compiled XKB actions.
