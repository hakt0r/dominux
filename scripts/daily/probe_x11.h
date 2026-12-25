/* probe_x11 — small Xlib pixel helpers for the daily-driver probes. */

#ifndef DOMINUX_PROBE_X11_H
#define DOMINUX_PROBE_X11_H

#include <stdint.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

#include "probe_common.h"

typedef struct {
    unsigned char r;
    unsigned char g;
    unsigned char b;
} probe_rgb;

static inline int probe_shift_of(unsigned long mask)
{
    int shift = 0;
    while (mask != 0 && (mask & 1u) == 0) {
        mask >>= 1;
        shift++;
    }
    return shift;
}

static inline void probe_image_pixel(XImage *image, int x, int y, probe_rgb *out)
{
    uint32_t value = 0;
    if (image->bits_per_pixel == 32 && image->byte_order == LSBFirst) {
        const uint8_t *row = (const uint8_t *)image->data + (size_t)y * (size_t)image->bytes_per_line;
        value = probe_rd32(row + (size_t)x * 4);
    } else {
        value = (uint32_t)XGetPixel(image, x, y);
    }
    out->r = (unsigned char)(((unsigned long)value & image->red_mask) >> probe_shift_of(image->red_mask));
    out->g = (unsigned char)(((unsigned long)value & image->green_mask) >> probe_shift_of(image->green_mask));
    out->b = (unsigned char)(((unsigned long)value & image->blue_mask) >> probe_shift_of(image->blue_mask));
}

static inline int probe_close_rgb(probe_rgb got, probe_rgb want, int tolerance)
{
    int dr = (int)got.r - (int)want.r;
    int dg = (int)got.g - (int)want.g;
    int db = (int)got.b - (int)want.b;
    if (dr < 0) dr = -dr;
    if (dg < 0) dg = -dg;
    if (db < 0) db = -db;
    return dr <= tolerance && dg <= tolerance && db <= tolerance;
}

static inline XImage *probe_get_image(Display *dpy, Drawable drawable, int x, int y, int width, int height)
{
    if (width <= 0 || height <= 0) return NULL;
    return XGetImage(dpy, drawable, x, y, (unsigned)width, (unsigned)height, AllPlanes, ZPixmap);
}

/* libX11's XCB allocator only refills its next-id slot through SyncHandle at
 * the end of an Xlib request, so a second XAllocID without an XSync asserts. */
static inline uint32_t probe_alloc_id(Display *dpy)
{
    uint32_t id = (uint32_t)XAllocID(dpy);
    XSync(dpy, False);
    return id;
}

#endif
