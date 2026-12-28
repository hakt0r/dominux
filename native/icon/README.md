# icon

`libdominux-icon.so.1` is the flat `dxicon_*` decoder feature library for tray
and notification icons. It statically embeds vendored `stb_image` (JPEG, GIF,
BMP; first GIF frame) and `nanosvg` + `nanosvgrast` (SVG rasterization). PNG
and XPM decoding stay pure JS in `src/icon/`.

- `dxicon_abi()` returns `1`.
- `dxicon_decode(data, length, format, target, max_side, max_pixels)` decodes
  one image into a process-local straight RGBA buffer; `format` is `jpeg`, `gif`,
  `bmp` or `svg` (empty sniffs). Returns `0` on success or a negative
  `DXICON_*` code.
- `dxicon_width()`, `dxicon_height()`, `dxicon_data()` and `dxicon_error()`
  expose the result or error text of the last call.
- `dxicon_decode` uses `target` as the SVG long side (at least 1 px) and
  enforces `max_side`/`max_pixels`; raster images keep source dimensions and
  are downscaled by the JS caller.

The shared object is built with hidden visibility, its version script,
SONAME, `-z defs`, and no dependencies beyond libc/libm.
