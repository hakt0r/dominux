# stb_image

Vendored single-header image decoder (JPEG, GIF, BMP, PNG, TGA, PNM) used by
`libdominux-icon.so.1`. It carries its own zlib/inflate implementation, so
zlib/miniz is not vendored this round. The build compiles only JPEG, GIF and
BMP; PNG and XPM stay pure JS in `src/icon/`, and SVG is rendered by
`native/vendor/nanosvg`.

The header is included from one translation unit (`native/icon/icon.c`) with
`STB_IMAGE_IMPLEMENTATION` and `STBI_NO_STDIO`. See `SOURCE` for the pinned
upstream commit and SHA-256.
