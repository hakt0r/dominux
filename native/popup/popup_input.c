#define _GNU_SOURCE

#include "popup_internal.h"

#define DX_DRAG_INTERVAL_US 16000

static gint64 dx_drag_sent_at;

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

static void dx_pointer_motion(int x, int y)
{
    gint64 now;

    if (x == dx_motion_x && y == dx_motion_y) return;
    if (dx_drag_active) {
        now = g_get_monotonic_time();
        if (dx_drag_sent_at != 0 && now - dx_drag_sent_at < DX_DRAG_INTERVAL_US) return;
        dx_drag_sent_at = now;
        dx_motion_x = x;
        dx_motion_y = y;
        dx_hit(x, y, "drag");
        return;
    }
    dx_motion_x = x;
    dx_motion_y = y;
    dx_hit(x, y, "move");
}

int dx_point_outside_popup(const XButtonEvent *button)
{
    Window popup = dx_popup_xid();
    XWindowAttributes attributes;

    if (dx_wheel_display == NULL || popup == None) return 0;
    if (!XGetWindowAttributes(dx_wheel_display, popup, &attributes)) return 0;
    return button->x_root < attributes.x || button->y_root < attributes.y ||
           button->x_root >= attributes.x + attributes.width ||
           button->y_root >= attributes.y + attributes.height;
}

static void dx_wheel_press(const XButtonEvent *button)
{
    if (button->window == dx_catcher || dx_point_outside_popup(button)) {
        dx_push_message("{\"type\":\"dismiss\"}");
        return;
    }
    if (button->button == 4 || button->button == 5) {
        if (dx_trace()) g_printerr("dxpopup: wheel %u\n", (unsigned)button->button);
        dx_scroll_by(button->button == 4 ? -1 : 1);
        return;
    }
    if (button->button != 1) return;
    dx_drag_active = 1;
    dx_drag_sent_at = 0;
    dx_motion_x = (int)button->x;
    dx_motion_y = (int)button->y;
    if (dx_trace()) g_printerr("dxpopup: press %d,%d\n", (int)button->x, (int)button->y);
    dx_hit(button->x, button->y, "press");
}

static void dx_wheel_release(const XButtonEvent *button)
{
    if (button->window == dx_catcher || button->button != 1) return;
    if (dx_trace()) g_printerr("dxpopup: release %d,%d\n", (int)button->x, (int)button->y);
    dx_drag_active = 0;
    dx_hit(button->x, button->y, "release");
}

/* GDK keeps buttons on XI2 here and never re-emits wheel buttons, so a
   second connection selects the core pointer events it does receive. */
void dx_watch_wheel(Window xid)
{
    const unsigned long motion_mask = PointerMotionMask | ButtonMotionMask | Button1MotionMask;
    int button;

    if (dx_wheel_display != NULL || xid == None) return;
    dx_wheel_display = XOpenDisplay(NULL);
    if (dx_wheel_display == NULL) {
        if (dx_trace()) g_printerr("dxpopup: wheel watch failed (no display)\n");
        return;
    }
    /* The popup owns its input directly: GTK gets buttons over XI2 but does not
       surface them to the widget, so all five are grabbed here. */
    XSelectInput(dx_wheel_display, xid, (long)motion_mask);
    for (button = 1; button <= 5; button++)
        XGrabButton(dx_wheel_display, (unsigned)button, AnyModifier, xid, False,
                    ButtonPressMask | ButtonReleaseMask | motion_mask, GrabModeAsync, GrabModeAsync, None, None);
    XFlush(dx_wheel_display);
    dx_wheel_channel = g_io_channel_unix_new(ConnectionNumber(dx_wheel_display));
    dx_wheel_source = g_io_add_watch(dx_wheel_channel, G_IO_IN | G_IO_HUP, dx_on_wheel_io, NULL);
    if (dx_trace())
        g_printerr("dxpopup: wheel watch xid=0x%lx fd=%d\n", (unsigned long)xid, ConnectionNumber(dx_wheel_display));
}

void dx_catcher_ensure(void)
{
    XSetWindowAttributes attributes;

    if (dx_catcher != None || dx_wheel_display == NULL) return;
    attributes.override_redirect = True;
    attributes.event_mask = ButtonPressMask | ButtonReleaseMask;
    dx_catcher = XCreateWindow(dx_wheel_display, DefaultRootWindow(dx_wheel_display), 0, 0, 1, 1, 0, 0, InputOnly,
                               CopyFromParent, CWOverrideRedirect | CWEventMask, &attributes);
}

/* The popup is an override-redirect window that is kept above ordinary
   windows; the catcher is mapped one stacking position below it so a press on
   the menu reaches the menu and a press anywhere else reaches the catcher. It
   starts at the popup's top edge, leaving the bar strip above it clickable. */
void dx_catcher_show(void)
{
    Display *display = dx_wheel_display;
    Window popup = dx_popup_xid();
    XWindowAttributes attributes;
    int screen;

    dx_catcher_ensure();
    if (dx_catcher == None || popup == None) return;
    if (!XGetWindowAttributes(display, popup, &attributes)) return;
    screen = DefaultScreen(display);
    XMoveResizeWindow(display, dx_catcher, 0, attributes.y, DisplayWidth(display, screen),
                      DisplayHeight(display, screen) - attributes.y);
    /* Raise the catcher over the tiled windows, then put the popup back on top
       of it. Stacking it directly below the popup is not enough: the window
       manager keeps the popup above the frames, so its sibling would stay
       below them and never see a click. */
    XMapRaised(display, dx_catcher);
    XRaiseWindow(display, popup);
    XFlush(display);
}

void dx_catcher_hide(void)
{
    if (dx_catcher == None || dx_wheel_display == NULL) return;
    XUnmapWindow(dx_wheel_display, dx_catcher);
    XFlush(dx_wheel_display);
}

gboolean dx_on_wheel_io(GIOChannel *channel, GIOCondition cond, gpointer data)
{
    (void)channel;
    (void)data;
    while (dx_wheel_display != NULL && XPending(dx_wheel_display) > 0) {
        XEvent event;
        XNextEvent(dx_wheel_display, &event);
        if (event.type == MotionNotify)
            dx_pointer_motion(event.xmotion.x, event.xmotion.y);
        else if (event.type == ButtonPress)
            dx_wheel_press(&event.xbutton);
        else if (event.type == ButtonRelease)
            dx_wheel_release(&event.xbutton);
    }
    return (cond & (G_IO_HUP | G_IO_ERR)) == 0 ? TRUE : FALSE;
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
    if (dx_wheel_display != NULL) return TRUE;
    if (dx_trace())
        g_printerr("dxpopup: button %u at %.0f,%.0f widget=%s\n", (unsigned)event->button, event->x, event->y,
                   widget == dx_area ? "area" : "window");
    if (dx_popup_outside(event)) {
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
    dx_hit(event->x, event->y, "press");
    return TRUE;
}

gboolean dx_on_button_release(GtkWidget *widget, GdkEventButton *event, gpointer data)
{
    (void)widget;
    (void)data;
    if (dx_wheel_display != NULL) return TRUE;
    if (event->button != 1) return FALSE;
    dx_hit(event->x, event->y, "release");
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
    if (dx_wheel_display != NULL) return TRUE;
    if (x == dx_motion_x && y == dx_motion_y) return TRUE;
    dx_motion_x = x;
    dx_motion_y = y;
    dx_hit(event->x, event->y, (event->state & GDK_BUTTON1_MASK) != 0 ? "drag" : "move");
    return TRUE;
}

void dx_hit(double x, double y, const char *kind)
{
    char *script;

    if (dx_view == NULL) return;
    script = g_strdup_printf("window.__dominux_hit(%d,%d,\"%s\")", (int)x, (int)y, kind);
    /* A drag only changes the DOM; the snapshot on eval completion is what
       turns that change into an announced frame the presenter can show. */
    dx_eval(script);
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
    dx_event_fd_signal();
    pthread_mutex_unlock(&dx_lock);
}
