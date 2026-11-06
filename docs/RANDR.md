# RandR in the dominux X server

The generic RANDR extension lives in `js/rt/x11/server/ext/randr.js`; the
dominux backend publishes its output table through `hooks.ext.randr` and applies
configuration through `hooks.ext.randr.configure`.

## Outputs and modes

- Every `/dev/dri/cardN` is opened at start-up. All connectors from all cards
  appear in `GetScreenResources`, connected or not.
- Connector and CRTC ids keep their DRM value on card 0 and are namespaced with
  the card index on other cards, so two GPUs cannot collide.
- A connector name that exists on more than one card is prefixed with its card
  index. `backend.outputs` keeps `cardIndex`, `cardPath`, `connectorId` and the
  real `drmCrtcId` for KMS.
- `GetOutputInfo` and `GetScreenResources` list every mode the connector
  reports. `GetCrtcInfo` reports the active mode and geometry.
- `config.mode` (name or `WxH`) forces a start-up mode. Otherwise the preferred
  mode wins, then the largest area, then the highest refresh; zero-sized modes
  are ignored.

## One scanned output at a time

The present pipeline (`src/backend/display.js` `present_cpu`/`present_prime`)
drives exactly **one CRTC**. All outputs are visible and switchable through
`xrandr`, but only the selected one is scanned out. Simultaneous multi-head
compositing is not implemented.

`SetCrtcConfig` switches that one scanout:

- a different mode on the driven output recreates the scanout buffers, updates
  `state.screen`, rebinds the root image and repaints;
- `--off` disables the CRTC and leaves the compositor running with a blank
  output;
- selecting another output moves the CRTC, primary plane, cursor plane and
  scanout buffers to that connector;
- `--primary` updates the primary output.

Hotplug is handled by the server loop, not by a read request: every five
seconds it re-reads the driven card's connectors and emits
`ScreenChangeNotify` when the table changed. Other cards are read at start-up
only, because their DRM node may block. Per-output damage events are not
generated for hotplug. `SetScreenSize` is a no-op because the screen size
follows the driven mode.

## Known limitations

- Only one CRTC is scanned out, as described above.
- The VT switch watcher remains attached to the card the server started on; a
  switch to a connector on another card is still configured, but VT ownership
  of the new card is not re-established.
- The other cards are opened read/write for enumeration and plane lookup; they
  are not made DRM master until one of their outputs is selected.
