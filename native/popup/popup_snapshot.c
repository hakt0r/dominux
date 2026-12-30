#define _GNU_SOURCE

#include "popup_internal.h"
#include <X11/extensions/shape.h>

gboolean dx_snapshot_idle(gpointer data)
{
    (void)data;
    dx_request_snapshot();
    return G_SOURCE_REMOVE;
}

void dx_request_snapshot(void)
{
    guint seq;

    if (dx_view == NULL) return;
    if (dx_snapshot_busy) {
        dx_snapshot_dirty = 1;
        return;
    }
    dx_snapshot_busy = 1;
    dx_snapshot_dirty = 0;
    dx_snapshot_started = g_get_monotonic_time();
    dx_snapshot_epoch = dx_document_epoch;
    seq = dx_snapshot_seq + 1;
    if (seq == 0) seq = 1;
    dx_snapshot_seq = seq;
    webkit_web_view_get_snapshot(dx_view, WEBKIT_SNAPSHOT_REGION_VISIBLE,
                                 WEBKIT_SNAPSHOT_OPTIONS_TRANSPARENT_BACKGROUND, NULL,
                                 dx_on_snapshot, GUINT_TO_POINTER(seq));
}

int dx_surface_image(cairo_surface_t *surface)
{
    return surface != NULL && cairo_surface_get_type(surface) == CAIRO_SURFACE_TYPE_IMAGE;
}

int dx_surface_width(cairo_surface_t *surface)
{
    return dx_surface_image(surface) ? cairo_image_surface_get_width(surface) : 0;
}

int dx_surface_height(cairo_surface_t *surface)
{
    return dx_surface_image(surface) ? cairo_image_surface_get_height(surface) : 0;
}

void dx_surface_clear(void)
{
    if (dx_surface != NULL) cairo_surface_destroy(dx_surface);
    dx_surface = NULL;
    dx_surface_seq = 0;
    dx_present_invalidate();
    dx_frame_clear();
}

void dx_frame_clear(void)
{
    pthread_mutex_lock(&dx_lock);
    g_free(dx_frame_data);
    dx_frame_data = NULL;
    dx_frame_width = 0;
    dx_frame_height = 0;
    dx_frame_stride = 0;
    dx_frame_top = 0;
    dx_frame_seq = 0;
    dx_frame_changed = 0;
    pthread_mutex_unlock(&dx_lock);
}

static guint dx_store_serial;

void dx_surface_store(cairo_surface_t *surface)
{
    if (dx_surface != NULL) cairo_surface_destroy(dx_surface);
    dx_surface = surface;
    dx_store_serial += 1;
    if (dx_store_serial == 0) dx_store_serial = 1;
    dx_surface_seq = dx_store_serial;
    dx_present_invalidate();
    if (dx_window_width == dx_target_width && dx_window_height == dx_target_height) dx_shape_sync();
    /* Every announced frame must carry the whole window: the client uploads it
       into a two-slot ring, and a changed-row band alone leaves the other slot's
       untouched rows undefined, which composited as wallpaper on the first
       open. Full frames cost a few MiB per menu event and keep every slot valid. */
    dx_frame_capture(1);
}

void dx_shape_sync(void)
{
    Display *display = dx_xdisplay();
    Window xid = dx_popup_xid();
    cairo_surface_t *surface = dx_surface;
    const unsigned char *data;
    unsigned char *bits;
    Pixmap mask;
    int width;
    int height;
    int stride;
    int row_bytes;
    int event_base = 0;
    int error_base = 0;
    int x;
    int y;

    if (dx_argb || display == NULL || xid == None || surface == NULL) return;
    if (!dx_surface_image(surface) || cairo_image_surface_get_format(surface) != CAIRO_FORMAT_ARGB32) return;
    if (!XShapeQueryExtension(display, &event_base, &error_base)) return;
    cairo_surface_flush(surface);
    data = cairo_image_surface_get_data(surface);
    width = cairo_image_surface_get_width(surface);
    height = cairo_image_surface_get_height(surface);
    stride = cairo_image_surface_get_stride(surface);
    if (data == NULL || width <= 0 || height <= 0 || stride <= 0) return;
    row_bytes = (width + 7) / 8;
    bits = g_malloc0((size_t)row_bytes * (size_t)height);
    if (bits == NULL) return;
    /* Without an ARGB visual the compositor cannot blend the snapshot's alpha,
       so shape the window to the opaque panel instead of filling black corners. */
    for (y = 0; y < height; y++) {
        const unsigned char *row = data + (size_t)y * (size_t)stride;
        unsigned char *out = bits + (size_t)y * (size_t)row_bytes;
        for (x = 0; x < width; x++)
            if (row[(size_t)x * 4 + 3] >= 128) out[x >> 3] |= (unsigned char)(1u << (x & 7));
    }
    mask = XCreateBitmapFromData(display, DefaultRootWindow(display), (const char *)bits, (unsigned)width,
                                 (unsigned)height);
    g_free(bits);
    if (mask == None) return;
    XShapeCombineMask(display, xid, ShapeBounding, 0, 0, mask, ShapeSet);
    XFreePixmap(display, mask);
    XFlush(display);
}

int dx_surface_fits_target(cairo_surface_t *surface)
{
    return dx_surface_width(surface) == dx_target_width && dx_surface_height(surface) == dx_target_height;
}

/* WebKit hands over a snapshot of a page it has not painted yet: an ARGB
   surface whose every pixel is transparent. Presenting it blanks the menu for
   as long as the next snapshot takes, so it is dropped and asked for again. */
int dx_surface_blank(cairo_surface_t *surface)
{
    const unsigned char *data;
    int width;
    int height;
    int stride;
    int x;
    int y;

    if (surface == NULL || !dx_surface_image(surface)) return 0;
    cairo_surface_flush(surface);
    data = cairo_image_surface_get_data(surface);
    if (data == NULL) return 0;
    width = cairo_image_surface_get_width(surface);
    height = cairo_image_surface_get_height(surface);
    stride = cairo_image_surface_get_stride(surface);
    if (width <= 0 || height <= 0 || stride <= 0) return 1;
    for (y = 0; y < 64; y++) {
        int py = (y * (height - 1)) / 63;
        for (x = 0; x < 64; x++) {
            int px = (x * (width - 1)) / 63;
            if (data[(size_t)py * (size_t)stride + (size_t)px * 4 + 3] > 8) return 0;
        }
    }
    return 1;
}

void dx_on_snapshot(GObject *source, GAsyncResult *result, gpointer data)
{
    cairo_surface_t *surface;
    GError *error = NULL;
    guint seq = GPOINTER_TO_UINT(data);
    int again;
    int fits;

    dx_snapshot_busy = 0;
    again = dx_snapshot_dirty;
    dx_snapshot_dirty = 0;
    surface = webkit_web_view_get_snapshot_finish(WEBKIT_WEB_VIEW(source), result, &error);
    if (error != NULL) g_error_free(error);
    if (surface == NULL) return;
    if (seq != dx_snapshot_seq || source != G_OBJECT(dx_view) || seq < dx_accept_seq ||
        dx_snapshot_epoch != dx_document_epoch) {
        if (dx_trace())
            g_printerr("dxpopup: SNAPSHOT seq=%u %dx%d dropped (accept>=%u current=%u)\n", seq,
                       dx_surface_width(surface), dx_surface_height(surface), dx_accept_seq, dx_snapshot_seq);
        cairo_surface_destroy(surface);
    } else {
        fits = dx_surface_fits_target(surface);
        if (!dx_load_done) {
            if (dx_trace()) g_printerr("dxpopup: SNAPSHOT seq=%u before load, dropped\n", seq);
            cairo_surface_destroy(surface);
            dx_snapshot_dirty = 1;
            return;
        }
        if (dx_trace())
            g_printerr("dxpopup: SNAPSHOT seq=%u %dx%d fits=%d %.1fms accept>=%u%s\n", seq, dx_surface_width(surface),
                       dx_surface_height(surface), fits, (g_get_monotonic_time() - dx_snapshot_started) / 1000.0,
                       dx_accept_seq, again ? " dirty" : "");
        if (!fits) {
            cairo_surface_destroy(surface);
            if (((dx_pending_show != 0 && dx_show_ready) || dx_prefetch_current()) &&
                dx_snapshot_retries++ < 12) {
                dx_accept_seq = dx_snapshot_seq + 1;
                dx_request_snapshot();
            }
            if (again && dx_view != NULL) dx_request_snapshot();
            return;
        }
        if (dx_surface_blank(surface) && dx_snapshot_retries++ < 12) {
            if (dx_trace()) g_printerr("dxpopup: SNAPSHOT seq=%u blank, dropped\n", seq);
            cairo_surface_destroy(surface);
            dx_accept_seq = dx_snapshot_seq + 1;
            g_idle_add(dx_snapshot_idle, NULL);
            return;
        }
        dx_surface_store(surface);
        dx_cache_store(dx_document_html, dx_document_width, dx_document_height, dx_surface);
        if (dx_prefetch_ready(dx_document_html, dx_document_width, dx_document_height)) {
            dx_prefetch_pump_soon();
            return;
        }
        if (dx_pending_show != 0 && dx_show_ready) {
            if (dx_window_visible()) {
                dx_pending_show = 0;
                dx_show_ready = 0;
                dx_snapshot_retries = 0;
                dx_show_timer_stop();
                dx_frame_announce();
            } else {
                dx_snapshot_retries = 0;
                dx_show_now();
            }
        } else if (fits) {
            dx_snapshot_retries = 0;
            dx_frame_announce();
        }
    }
    if (again && dx_view != NULL) dx_request_snapshot();
}

void dx_present_invalidate(void)
{
    if (dx_present != NULL) cairo_surface_destroy(dx_present);
    dx_present = NULL;
    dx_present_width = 0;
    dx_present_height = 0;
    dx_present_seq = 0;
    /* A captured frame is only good for the layout it was cut from; announcing
       it after a resize would present the wrong rows at the wrong offset. */
    dx_frame_changed = 0;
}

/* Fits the accepted snapshot to the window once. A same-size ARGB snapshot is
   referenced rather than copied; anything else is scaled into one surface. */
cairo_surface_t *dx_composite_frame(void)
{
    cairo_t *cr;
    int width = dx_target_width;
    int height = dx_target_height;
    int source_width;
    int source_height;

    if (dx_surface == NULL || width <= 0 || height <= 0) return NULL;
    if (dx_present != NULL && dx_present_width == width && dx_present_height == height &&
        dx_present_seq == dx_surface_seq)
        return dx_present;
    source_width = dx_surface_width(dx_surface);
    source_height = dx_surface_height(dx_surface);
    if (source_width <= 0 || source_height <= 0) return NULL;
    /* A surface of the wrong size is a frame for a previous layout; showing it
       scaled is exactly the half-menu skew. Keep the last good frame instead. */
    if (source_width != width || source_height != height) return NULL;
    dx_present_invalidate();
    if (dx_argb && dx_surface_image(dx_surface) && cairo_image_surface_get_format(dx_surface) == CAIRO_FORMAT_ARGB32)
        dx_present = cairo_surface_reference(dx_surface);
    else {
        dx_present = cairo_image_surface_create(CAIRO_FORMAT_ARGB32, width, height);
        cr = cairo_create(dx_present);
        if (dx_argb) {
            cairo_set_operator(cr, CAIRO_OPERATOR_SOURCE);
            cairo_set_source_rgba(cr, 0.0, 0.0, 0.0, 0.0);
            cairo_paint(cr);
            cairo_set_operator(cr, CAIRO_OPERATOR_OVER);
        } else {
            cairo_set_source_rgb(cr, 0.070588, 0.070588, 0.113725);
            cairo_paint(cr);
        }
        cairo_set_source_surface(cr, dx_surface, 0, 0);
        cairo_paint(cr);
        cairo_destroy(cr);
        cairo_surface_flush(dx_present);
    }
    dx_present_width = width;
    dx_present_height = height;
    dx_present_seq = dx_surface_seq;
    return dx_present;
}

/* The accepted snapshot as premultiplied BGRA, captured once per frame. The
   GTK thread owns the cairo surface and the JS thread copies the bytes out, so
   the copy happens under the queue lock rather than aliasing the surface. */
/* The rows that differ from the last transmitted frame are the only ones the
   GPU has to upload: a partial present draws that band at its y offset and the
   window keeps the rest. A size change or a remap forces the whole frame. */
void dx_frame_capture(int force_full)
{
    cairo_surface_t *frame;
    const unsigned char *data;
    unsigned char *copy;
    size_t band_bytes;
    int width;
    int height;
    int stride;
    int top = 0;
    int bottom;
    int row;

    frame = dx_composite_frame();
    if (frame == NULL || !dx_surface_image(frame)) return;
    cairo_surface_flush(frame);
    data = cairo_image_surface_get_data(frame);
    if (data == NULL) return;
    stride = cairo_image_surface_get_stride(frame);
    width = cairo_image_surface_get_width(frame);
    height = cairo_image_surface_get_height(frame);
    if (width <= 0 || height <= 0 || stride <= 0) return;
    /* Only clear the pending flag once there is a frame to cut from: a capture
       that finds nothing must leave the last announced frame claimable. */
    dx_frame_changed = 0;
    bottom = height;
    if (!force_full && dx_frame_last != NULL && dx_frame_last_width == width && dx_frame_last_height == height &&
        dx_frame_last_stride == stride) {
        top = -1;
        for (row = 0; row < height; row++) {
            if (memcmp(data + (size_t)row * stride, dx_frame_last + (size_t)row * stride, (size_t)stride) == 0)
                continue;
            if (top < 0) top = row;
            bottom = row + 1;
        }
        if (top < 0) return;
    }
    if (dx_frame_last == NULL || dx_frame_last_width != width || dx_frame_last_height != height ||
        dx_frame_last_stride != stride) {
        g_free(dx_frame_last);
        dx_frame_last = g_malloc((size_t)stride * (size_t)height);
        if (dx_frame_last == NULL) return;
        dx_frame_last_width = width;
        dx_frame_last_height = height;
        dx_frame_last_stride = stride;
    }
    for (row = top; row < bottom; row++)
        memcpy(dx_frame_last + (size_t)row * stride, data + (size_t)row * stride, (size_t)stride);
    band_bytes = (size_t)stride * (size_t)(bottom - top);
    copy = g_malloc(band_bytes);
    if (copy == NULL) return;
    memcpy(copy, data + (size_t)top * stride, band_bytes);
    pthread_mutex_lock(&dx_lock);
    g_free(dx_frame_data);
    dx_frame_data = copy;
    dx_frame_width = width;
    dx_frame_height = bottom - top;
    dx_frame_stride = stride;
    dx_frame_top = top;
    dx_frame_seq = dx_surface_seq;
    dx_frame_changed = 1;
    pthread_mutex_unlock(&dx_lock);
    if (dx_trace())
        g_printerr("dxpopup: FRAME %dx%d band y=%d rows=%d %zu bytes\n", width, height, top, bottom - top, band_bytes);
}

/* Only a mapped popup has somewhere to put the frame; the JS presenter owns
   the DRI3/Present call that follows this message. */
void dx_frame_announce(void)
{
    char text[256];
    Window xid = dx_popup_xid();
    guint seq;

    if (xid == None || !dx_frame_changed || !dx_is_open()) return;
    pthread_mutex_lock(&dx_lock);
    if (dx_frame_data == NULL || dx_frame_width <= 0 || dx_frame_height <= 0) {
        pthread_mutex_unlock(&dx_lock);
        return;
    }
    seq = dx_frame_seq;
    snprintf(
        text, sizeof(text),
        "{\"type\":\"frame\",\"seq\":%u,\"doc\":%u,\"window\":%lu,\"width\":%d,"
        "\"height\":%d,\"stride\":%d,\"depth\":%d,\"y\":%d}",
        seq, dx_document_seq, (unsigned long)xid, dx_frame_width, dx_frame_height, dx_frame_stride, dx_argb ? 32 : 24,
        dx_frame_top);
    pthread_mutex_unlock(&dx_lock);
    dx_push_message(text);
}

/* The accepted snapshot, its geometry and the window it belongs to, copied
   into caller-owned buffers. Returns the byte count or -1. */
int dx_popup_frame(char *buffer, int capacity, char *meta)
{
    int32_t words[7];
    int bytes;

    if (buffer == NULL || capacity <= 0 || meta == NULL) {
        errno = EINVAL;
        return -1;
    }
    pthread_mutex_lock(&dx_lock);
    if (dx_frame_data == NULL || dx_frame_width <= 0 || dx_frame_height <= 0) {
        pthread_mutex_unlock(&dx_lock);
        errno = EAGAIN;
        return -1;
    }
    bytes = dx_frame_stride * dx_frame_height;
    if (bytes > capacity) {
        pthread_mutex_unlock(&dx_lock);
        errno = EMSGSIZE;
        return -1;
    }
    memcpy(buffer, dx_frame_data, (size_t)bytes);
    words[0] = dx_frame_width;
    words[1] = dx_frame_height;
    words[2] = dx_frame_stride;
    words[3] = dx_argb != 0 ? 32 : 24;
    words[4] = (int32_t)dx_frame_seq;
    words[5] = dx_frame_top;
    words[6] = 0;
    pthread_mutex_unlock(&dx_lock);
    memcpy(meta, words, sizeof(words));
    return bytes;
}
