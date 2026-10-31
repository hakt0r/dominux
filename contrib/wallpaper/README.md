# dominux wallpaper

A 2560×1600 JPEG rendered from `dominux.html` — the same canvas scene as the
homepage: teal and violet aurora lobes, a thin horizon arc, a dot grid and the
`dominux` wordmark, all driven by the CI palette.

The session prefers this image over the generated PPM. Drop `dominux.jpg` or
`dominux.png` into this directory in an install to ship your own; any of
`dominux.jpg`, `dominux.png`, `wallpaper.jpg`, `wallpaper.png` is used as-is and
cached under `~/.cache/dominux/`. When none is present the session falls back to
`tools/session/wallpaper.js`, which draws a PPM from the same palette.

Regenerate the JPEG:

1. Open `dominux.html` at a 2560×1600 viewport.
2. Capture the page (or `canvas.toDataURL('image/png')`).
3. `convert dominux.png -strip -interlace Plane -sampling-factor 4:2:0 -quality 92 dominux.jpg`
