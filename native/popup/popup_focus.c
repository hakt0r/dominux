#define _GNU_SOURCE

#include "popup_internal.h"

gboolean dx_on_focus_out(GtkWidget *window, GdkEvent *event, gpointer data)
{
    (void)window;
    (void)event;
    (void)data;
    if (dx_trace())
        g_printerr("dxpopup: focus-out-event visible=%d closing=%d\n",
                   dx_window != NULL && gtk_widget_get_visible(dx_window), dx_closing);
    if (dx_window == NULL || dx_closing || !gtk_widget_get_visible(dx_window)) return FALSE;
    dx_schedule_focus_check();
    return FALSE;
}

/* GDK's XI2 translator treats core FocusIn/FocusOut as synthetic only, and
   dominux emits them as core events. The filter reads them before GDK drops
   them, so the popup sees the focus it actually owns. */
GdkFilterReturn dx_focus_filter(GdkXEvent *xevent, GdkEvent *event, gpointer data)
{
    XEvent *x = (XEvent *)xevent;

    (void)event;
    (void)data;
    if ((x->type == ButtonPress || x->type == ButtonRelease) && (x->xbutton.button == 4 || x->xbutton.button == 5) &&
        dx_window_is_popup(x->xany.window)) {
        if (x->type == ButtonPress) dx_scroll_by(x->xbutton.button == 4 ? -1 : 1);
        return GDK_FILTER_REMOVE;
    }
    if (x->type != FocusIn && x->type != FocusOut) return GDK_FILTER_CONTINUE;
    if (x->xfocus.window != dx_popup_xid()) return GDK_FILTER_CONTINUE;
    if (dx_trace())
        g_printerr("dxpopup: core %s detail=%d mode=%d\n", x->type == FocusIn ? "FocusIn" : "FocusOut",
                   x->xfocus.detail, x->xfocus.mode);
    if (x->type == FocusOut && !dx_closing && dx_window != NULL && gtk_widget_get_visible(dx_window))
        dx_schedule_focus_check();
    return GDK_FILTER_CONTINUE;
}

void dx_watch_focus(void)
{
    GdkWindow *window;
    Display *display;
    Window xid;
    XWindowAttributes attributes;

    if (dx_window == NULL) return;
    window = gtk_widget_get_window(dx_window);
    if (window == NULL || window == dx_focus_watch) return;
    display = dx_xdisplay();
    xid = dx_popup_xid();
    if (display != NULL && xid != None && XGetWindowAttributes(display, xid, &attributes) != 0)
        XSelectInput(display, xid, attributes.your_event_mask | FocusChangeMask | ButtonPressMask | ButtonReleaseMask);
    dx_focus_watch = window;
    gdk_window_add_filter(window, dx_focus_filter, NULL);
    dx_watch_wheel(xid);
    if (dx_trace()) g_printerr("dxpopup: focus watch xid=0x%lx\n", (unsigned long)xid);
}

/* GDK keeps buttons on XI2 here and never re-emits wheel buttons, so a
   second connection selects the core ButtonPress it does receive. */
void dx_watch_wheel(Window xid)
{
    int button;

    if (dx_wheel_display != NULL || xid == None) return;
    dx_wheel_display = XOpenDisplay(NULL);
    if (dx_wheel_display == NULL) {
        if (dx_trace()) g_printerr("dxpopup: wheel watch failed (no display)\n");
        return;
    }
    /* The popup owns its input directly: GTK gets buttons over XI2 but does not
       surface them to the widget, so all five are grabbed here. */
    for (button = 1; button <= 5; button++)
        XGrabButton(dx_wheel_display, (unsigned)button, AnyModifier, xid, False, ButtonPressMask | ButtonReleaseMask,
                    GrabModeAsync, GrabModeAsync, None, None);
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
        if (event.type != ButtonPress) continue;
        if (event.xbutton.window == dx_catcher) {
            dx_hit(-1, -1, "click");
            dx_push_message("{\"type\":\"dismiss\"}");
            continue;
        }
        if (event.xbutton.button == 4 || event.xbutton.button == 5) {
            if (dx_trace()) g_printerr("dxpopup: wheel %u\n", (unsigned)event.xbutton.button);
            dx_scroll_by(event.xbutton.button == 4 ? -1 : 1);
        } else if (event.xbutton.button == 1) {
            if (dx_trace()) g_printerr("dxpopup: click %d,%d\n", (int)event.xbutton.x, (int)event.xbutton.y);
            dx_hit(event.xbutton.x, event.xbutton.y, "click");
        }
    }
    return (cond & (G_IO_HUP | G_IO_ERR)) == 0 ? TRUE : FALSE;
}

gboolean dx_on_map(GtkWidget *window, GdkEvent *event, gpointer data)
{
    (void)event;
    (void)data;
    dx_pin_background(window);
    dx_pin_background(dx_area);
    if (dx_trace()) g_printerr("dxpopup: MAP xid=%lu\n", (unsigned long)dx_popup_xid());
    dx_watch_focus();
    dx_shape_sync();
    dx_request_focus();
    dx_grab_seat();
    dx_catcher_show();
    return FALSE;
}

gboolean dx_on_unmap(GtkWidget *window, GdkEvent *event, gpointer data)
{
    (void)window;
    (void)event;
    (void)data;
    if (dx_trace()) g_printerr("dxpopup: UNMAP xid=%lu\n", (unsigned long)dx_popup_xid());
    dx_catcher_hide();
    return FALSE;
}

gboolean dx_on_key_press(GtkWidget *window, GdkEventKey *event, gpointer data)
{
    char text[32];
    char escaped[160];
    char message[256];
    gunichar character;
    gchar *encoded;

    (void)window;
    (void)data;
    if (event->keyval == GDK_KEY_Escape) {
        dx_push_message("{\"type\":\"dismiss\"}");
        dx_push_job(DX_JOB_CLOSE, NULL, 0, 0, 0, 0);
        return TRUE;
    }
    text[0] = '\0';
    character = gdk_keyval_to_unicode(event->keyval);
    if (character >= 0x20 && character != 0x7f) {
        encoded = g_ucs4_to_utf8(&character, 1, NULL, NULL, NULL);
        if (encoded != NULL) {
            g_strlcpy(text, encoded, sizeof(text));
            g_free(encoded);
        }
    }
    dx_json_escape(escaped, sizeof(escaped), text);
    snprintf(message, sizeof(message), "{\"type\":\"key\",\"keyval\":%u,\"state\":%u,\"text\":\"%s\"}",
             (unsigned)event->keyval, (unsigned)event->state, escaped);
    dx_push_message(message);
    return TRUE;
}

void dx_grab_seat(void)
{
    /* Focus, not a seat grab. A pointer or keyboard grab would swallow the
       bar's clicks and every global shortcut, so a menu could not be switched
       or the launcher opened while it is up. Outside clicks are caught by the
       dedicated window below instead. */
    dx_request_focus();
}

void dx_ungrab_seat(void)
{
    GdkDisplay *display = gdk_display_get_default();
    GdkSeat *seat;

    if (display == NULL) return;
    seat = gdk_display_get_default_seat(display);
    if (seat != NULL) gdk_seat_ungrab(seat);
}

Display *dx_xdisplay(void)
{
    GdkDisplay *display = gdk_display_get_default();

    return display == NULL ? NULL : GDK_DISPLAY_XDISPLAY(display);
}

Window dx_popup_xid(void)
{
    GdkWindow *window;

    if (dx_window == NULL) return None;
    window = gtk_widget_get_window(dx_window);
    return window == NULL ? None : gdk_x11_window_get_xid(window);
}

Window dx_current_focus(void)
{
    Display *display = dx_xdisplay();
    Window focus = None;
    int revert = 0;

    if (display == NULL) return None;
    XGetInputFocus(display, &focus, &revert);
    return focus;
}

Window dx_pointer_child(void)
{
    Display *display = dx_xdisplay();

    Window root, root_return, child_return = None;
    int root_x, root_y, window_x, window_y;
    unsigned int mask = 0;
    if (display == NULL) return None;
    root = DefaultRootWindow(display);
    if (!XQueryPointer(display, root, &root_return, &child_return, &root_x, &root_y, &window_x, &window_y, &mask))
        return None;
    return child_return;
}

/* X reports only the window that lost focus, so the new owner is read back
   from the server. Focus left the popup only when that owner is a foreign
   window: an ancestor walk covers GTK's own child windows. */
int dx_window_is_popup(Window window)
{
    Display *display = dx_xdisplay();
    Window xid = dx_popup_xid();
    int depth = 0;

    if (display == NULL || xid == None) return 0;
    while (window != None && window != xid && depth < 64) {
        Window root = None, parent = None, *children = NULL;
        unsigned int count = 0;
        if (!XQueryTree(display, window, &root, &parent, &children, &count)) return 0;
        if (children != NULL) XFree(children);
        window = parent;
        depth += 1;
    }
    return window == xid;
}

int dx_focus_lost(void)
{
    Window focus = dx_current_focus();

    if (focus == PointerRoot) focus = dx_pointer_child();
    if (focus == None) return 0;
    return !dx_window_is_popup(focus);
}

void dx_remember_focus(void)
{
    Window focus;

    if (dx_prior_focus_valid) return;
    focus = dx_current_focus();
    if (focus == None || focus == PointerRoot || dx_window_is_popup(focus)) return;
    dx_prior_focus = focus;
    dx_prior_focus_valid = 1;
}

void dx_focus_window(void)
{
    Display *display = dx_xdisplay();
    Window xid = dx_popup_xid();

    if (display == NULL || xid == None || dx_closing) return;
    if (dx_window == NULL || !gtk_widget_get_visible(dx_window)) return;
    dx_remember_focus();
    if (dx_area != NULL) gtk_window_set_focus(GTK_WINDOW(dx_window), dx_area);
    XSetInputFocus(display, xid, RevertToParent, CurrentTime);
    XFlush(display);
    if (dx_trace()) g_printerr("dxpopup: focus in xid=0x%lx\n", (unsigned long)xid);
}

gboolean dx_focus_idle_cb(gpointer data)
{
    (void)data;
    dx_focus_idle = 0;
    dx_focus_window();
    return G_SOURCE_REMOVE;
}

void dx_request_focus(void)
{
    if (dx_focus_idle != 0) return;
    dx_focus_idle = g_idle_add(dx_focus_idle_cb, NULL);
}

void dx_schedule_focus_check(void)
{
    if (dx_focus_timer == 0) dx_focus_timer = g_timeout_add(60, dx_focus_check_cb, NULL);
}

gboolean dx_focus_check_cb(gpointer data)
{
    (void)data;
    dx_focus_timer = 0;
    if (dx_window == NULL || dx_closing || !gtk_widget_get_visible(dx_window)) return G_SOURCE_REMOVE;
    if (!dx_focus_lost()) {
        if (dx_trace()) g_printerr("dxpopup: focus out ignored, still inside\n");
        return G_SOURCE_REMOVE;
    }
    if (dx_trace()) g_printerr("dxpopup: focus out to 0x%lx, closing\n", (unsigned long)dx_current_focus());
    dx_hide_window();
    return G_SOURCE_REMOVE;
}

void dx_restore_focus(void)
{
    Display *display = dx_xdisplay();
    Window focus;
    XWindowAttributes attributes;

    if (!dx_prior_focus_valid) return;
    dx_prior_focus_valid = 0;
    if (display == NULL || dx_prior_focus == None) return;
    focus = dx_current_focus();
    if (focus != None && focus != PointerRoot && !dx_window_is_popup(focus)) return;
    if (!XGetWindowAttributes(display, dx_prior_focus, &attributes)) return;
    XSetInputFocus(display, dx_prior_focus, RevertToPointerRoot, CurrentTime);
    XFlush(display);
    if (dx_trace()) g_printerr("dxpopup: focus restored to 0x%lx\n", (unsigned long)dx_prior_focus);
}
