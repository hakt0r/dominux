#define _GNU_SOURCE

#include "popup_internal.h"

void dx_json_escape(char *out, size_t capacity, const char *text)
{
    size_t at = 0;
    const unsigned char *cursor;

    for (cursor = (const unsigned char *)text; *cursor != '\0' && at + 8 < capacity; cursor++) {
        if (*cursor == '"' || *cursor == '\\') {
            out[at++] = '\\';
            out[at++] = (char)*cursor;
        } else if (*cursor < 0x20)
            at += (size_t)snprintf(out + at, capacity - at, "\\u%04x", *cursor);
        else
            out[at++] = (char)*cursor;
    }
    out[at] = '\0';
}

void dx_center_window(int *x, int *y, int width, int height)
{
    GdkDisplay *display = gdk_display_get_default();
    GdkMonitor *monitor;
    GdkRectangle geometry;

    *x = 0;
    *y = 0;
    if (display == NULL) return;
    monitor = gdk_display_get_monitor(display, 0);
    if (monitor == NULL) return;
    gdk_monitor_get_geometry(monitor, &geometry);
    *x = geometry.x + (geometry.width - width) / 2;
    *y = geometry.y + (geometry.height - height) / 3;
}

void dx_eval(const char *script)
{
    if (dx_view == NULL || script == NULL) return;
    webkit_web_view_evaluate_javascript(dx_view, script, -1, NULL, NULL, NULL, dx_on_eval_done, NULL);
}

void dx_on_eval_done(GObject *source, GAsyncResult *result, gpointer data)
{
    GError *error = NULL;
    JSCValue *value;

    (void)data;
    value = webkit_web_view_evaluate_javascript_finish(WEBKIT_WEB_VIEW(source), result, &error);
    if (error != NULL) g_error_free(error);
    if (value != NULL) g_object_unref(value);
    if (dx_view != NULL && source == G_OBJECT(dx_view)) dx_request_snapshot();
}

void dx_pin_background(GtkWidget *widget)
{
    GdkWindow *window;

    if (widget == NULL || !gtk_widget_get_realized(widget)) return;
    window = gtk_widget_get_window(widget);
    if (window == NULL) return;
    /* GDK clears a toplevel's background through cairo on expose unless the
       window has no background pattern. That clear ran just after the first
       Present and erased the presented menu: the first-open blip. */
    gtk_widget_set_app_paintable(widget, TRUE);
    G_GNUC_BEGIN_IGNORE_DEPRECATIONS
    gdk_window_set_background_pattern(window, NULL);
    G_GNUC_END_IGNORE_DEPRECATIONS
}

void dx_on_realize(GtkWidget *widget, gpointer data)
{
    (void)data;
    dx_pin_background(widget);
}

gboolean dx_on_draw(GtkWidget *widget, cairo_t *cr, gpointer data)
{
    (void)cr;
    (void)data;
    /* GTK applies the CSS background after the default realize handler, so the
       window can regain a background pixmap that GDK then clears with
       CopyArea. Re-assert the no-background state on every draw. */
    dx_pin_background(widget);
    /* The frame reaches the window through DRI3/Present, so the draw is claimed
       and left empty: painting here would cover the presented pixels. */
    return TRUE;
}

int dx_popup_outside(const GdkEventButton *event)
{
    GdkWindow *window;
    int origin_x = 0;
    int origin_y = 0;

    if (dx_window == NULL) return 0;
    window = gtk_widget_get_window(dx_window);
    if (window == NULL) return 0;
    gdk_window_get_origin(window, &origin_x, &origin_y);
    return event->x_root < origin_x || event->y_root < origin_y || event->x_root >= origin_x + dx_window_width ||
           event->y_root >= origin_y + dx_window_height;
}

gboolean dx_on_button(GtkWidget *widget, GdkEventButton *event, gpointer data)
{
    (void)widget;
    (void)data;
    if (dx_trace())
        g_printerr("dxpopup: button %u at %.0f,%.0f widget=%s\n", (unsigned)event->button, event->x, event->y,
                   widget == dx_area ? "area" : "window");
    if (dx_popup_outside(event)) {
        dx_hit(-1, -1, "click");
        /* Pages that do not implement the hit test (toasts, the launcher) must
           still receive the dismissal; a missing function cannot send one. */
        dx_push_message("{\"type\":\"dismiss\"}");
        return TRUE;
    }
    if (event->button == 4 || event->button == 5) {
        if (dx_trace()) g_printerr("dxpopup: wheel button %u\n", (unsigned)event->button);
        dx_scroll_by(event->button == 4 ? -1 : 1);
        return TRUE;
    }
    if (event->button != 1) return FALSE;
    dx_request_focus();
    dx_hit(event->x, event->y, "click");
    return TRUE;
}

void dx_scroll_by(int direction)
{
    char script[96];

    if (direction == 0) return;
    snprintf(script, sizeof(script), "window.__dominux_scroll && window.__dominux_scroll(%d)", direction * 120);
    dx_eval(script);
}

/* The WebView is offscreen: GTK cannot scroll it, so wheel motion is handed to
   the page, which owns the one scrollable element. */
gboolean dx_on_scroll(GtkWidget *widget, GdkEventScroll *event, gpointer data)
{
    double delta;

    (void)data;
    if (dx_trace())
        g_printerr("dxpopup: scroll-event dir=%d widget=%s\n", (int)event->direction,
                   widget == dx_area ? "area" : "window");
    switch (event->direction) {
    case GDK_SCROLL_UP:
        delta = -1.0;
        break;
    case GDK_SCROLL_DOWN:
        delta = 1.0;
        break;
    case GDK_SCROLL_SMOOTH:
        delta = event->delta_y;
        break;
    default:
        return TRUE;
    }
    if (delta == 0.0) return TRUE;
    if (dx_trace()) g_printerr("dxpopup: scroll %.2f\n", delta);
    dx_scroll_by(delta < 0 ? -1 : 1);
    return TRUE;
}

gboolean dx_on_motion(GtkWidget *widget, GdkEventMotion *event, gpointer data)
{
    int x = (int)event->x;
    int y = (int)event->y;
    (void)widget;
    (void)data;
    if (x == dx_motion_x && y == dx_motion_y) return TRUE;
    dx_motion_x = x;
    dx_motion_y = y;
    dx_hit(event->x, event->y, "move");
    return TRUE;
}

void dx_hit(double x, double y, const char *kind)
{
    char *script;

    if (dx_view == NULL) return;
    script = g_strdup_printf("window.__dominux_hit(%d,%d,\"%s\")", (int)x, (int)y, kind);
    webkit_web_view_evaluate_javascript(dx_view, script, -1, NULL, NULL, NULL, NULL, NULL);
    g_free(script);
}

/* A size report is only actionable when it names the sequence of the document
   that is loaded now; a replaced menu may still report its old size. */
int dx_size_report_for_document(const char *text)
{
    const char *at;

    if (strstr(text, "\"type\":\"size\"") == NULL) return 0;
    if (!dx_document_seq_known) return 1;
    at = strstr(text, "\"seq\":");
    if (at == NULL) return 1;
    return (guint)strtoul(at + 6, NULL, 10) == dx_document_seq;
}

void dx_on_message(WebKitUserContentManager *manager, WebKitJavascriptResult *result, gpointer data)
{
    JSCValue *value;
    char *text;

    (void)manager;
    (void)data;
    value = webkit_javascript_result_get_js_value(result);
    if (value == NULL) return;
    text = jsc_value_to_string(value);
    if (text == NULL) return;
    if (dx_pending_show == 1 && dx_size_report_for_document(text)) {
        dx_pending_show = 2;
        dx_show_ready = 0;
        dx_accept_seq = dx_snapshot_seq + 1;
        if (dx_trace()) g_printerr("dxpopup: SIZE seq=%u pending=2 accept>=%u\n", dx_document_seq, dx_accept_seq);
    }
    dx_push_message(text);
    g_free(text);
}

void dx_push_message(const char *text)
{
    unsigned int index;
    size_t length;

    pthread_mutex_lock(&dx_lock);
    if (dx_slot_count == DX_POPUP_SLOTS) {
        dx_slot_head = (dx_slot_head + 1) % DX_POPUP_SLOTS;
        dx_slot_count -= 1;
    }
    index = (dx_slot_head + dx_slot_count) % DX_POPUP_SLOTS;
    length = strlen(text);
    if (length >= DX_POPUP_SLOT_BYTES) length = DX_POPUP_SLOT_BYTES - 1;
    memcpy(dx_slots[index], text, length);
    dx_slots[index][length] = '\0';
    dx_slot_count += 1;
    pthread_mutex_unlock(&dx_lock);
}
