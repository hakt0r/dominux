# nanosvg

Vendored single-header SVG parser (`nanosvg.h`) and rasterizer
(`nanosvgrast.h`) used by `libdominux-icon.so.1` for tray and notification
icons. Both headers are compiled in `native/icon/icon.c` with their
implementation macros and without libsvg/librsvg. See `SOURCE` for the pinned
commit and SHA-256.
