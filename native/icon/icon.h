#ifndef DOMINUX_ICON_H
#define DOMINUX_ICON_H

#include "../dominux_export.h"

#ifdef __cplusplus
extern "C" {
#endif

#define DXICON_ABI_VERSION 1
#define DXICON_OK 0
#define DXICON_ERR -1
#define DXICON_FORMAT -2
#define DXICON_LIMIT -3
#define DXICON_MEMORY -4
#define DXICON_INPUT -5

/* Decodes one raster or SVG icon into a process-local straight RGBA buffer.
   `format` is "jpeg", "gif", "bmp" or "svg" (empty sniffs the bytes).
   `target` is the requested SVG raster long side; raster images keep their
   source dimensions and are scaled by the caller. Returns DXICON_OK and
   publishes width/height/data, or a negative DXICON_* code with error text. */
DX_EXPORT int dxicon_abi(void);
DX_EXPORT int dxicon_decode(const void *data, int length, const char *format,
	int target, int max_side, int max_pixels);
DX_EXPORT int dxicon_width(void);
DX_EXPORT int dxicon_height(void);
DX_EXPORT const unsigned char *dxicon_data(void);
DX_EXPORT const char *dxicon_error(void);

#ifdef __cplusplus
}
#endif

#endif
