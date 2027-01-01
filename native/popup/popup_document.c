#define _GNU_SOURCE

#include "popup_internal.h"

/* The document embeds its sequence number (`window.__dominux_seq=N`), which
   changes on every render of the same menu. Identity ignores the value so a
   resident view can be re-used; the number itself gates size messages. */
#define DX_SEQ_KEY "window.__dominux_seq="

int dx_try_argb(GtkWidget *window)
{
    GdkScreen *screen = gtk_widget_get_screen(window);
    GdkDisplay *display;
    Display *xdisplay;
    GdkVisual *visual = NULL;
    XVisualInfo info;
    const char *setting = getenv("DOMINUX_POPUP_ALPHA");

    if (screen == NULL || (setting != NULL && atoi(setting) == 0)) return 0;
    display = gdk_screen_get_display(screen);
    if (display == NULL) return 0;
    xdisplay = GDK_DISPLAY_XDISPLAY(display);
    if (XMatchVisualInfo(xdisplay, gdk_x11_screen_get_screen_number(screen), 32, TrueColor, &info))
        visual = gdk_x11_screen_lookup_visual(screen, info.visual->visualid);
    if (visual == NULL) visual = gdk_screen_get_rgba_visual(screen);
    if (visual == NULL) return 0;
    G_GNUC_BEGIN_IGNORE_DEPRECATIONS
    if (gdk_visual_get_depth(visual) != 32) return 0;
    G_GNUC_END_IGNORE_DEPRECATIONS
    gtk_widget_set_visual(window, visual);
    gtk_widget_set_app_paintable(window, TRUE);
    return 1;
}

int dx_make_offscreen(int width, int height)
{
    WebKitUserContentManager *manager;
    GtkWidget *offscreen;
    GtkWidget *view;
    GdkRGBA clear = {0.0, 0.0, 0.0, 0.0};

    manager = webkit_user_content_manager_new();
    g_signal_connect(manager, "script-message-received::" DX_POPUP_HANDLER, G_CALLBACK(dx_on_message), NULL);
    webkit_user_content_manager_register_script_message_handler(manager, DX_POPUP_HANDLER);
    view = GTK_WIDGET(webkit_web_view_new_with_user_content_manager(manager));
    g_object_unref(manager);
    if (view == NULL) return -1;
    webkit_web_view_set_background_color(WEBKIT_WEB_VIEW(view), &clear);
    offscreen = gtk_offscreen_window_new();
    gtk_window_set_default_size(GTK_WINDOW(offscreen), width, height);
    gtk_widget_set_size_request(view, width, height);
    gtk_container_add(GTK_CONTAINER(offscreen), view);
    g_signal_connect(view, "load-changed", G_CALLBACK(dx_on_load_changed), NULL);
    gtk_widget_show_all(offscreen);
    dx_offscreen = offscreen;
    dx_view = WEBKIT_WEB_VIEW(view);
    dx_view_width = width;
    dx_view_height = height;
    return 0;
}

int dx_offscreen_fits(int width, int height)
{
    return dx_offscreen != NULL && dx_view_width == width && dx_view_height == height;
}

/* A hidden WebView never reflows to a new size request: it keeps the layout it
   was last shown at and keeps handing back snapshots of that layout. Warming a
   popup at a size the current view was not built for therefore has to rebuild
   the view, or every snapshot is the old size and no frame can fit the window. */
void dx_fit_offscreen(int width, int height)
{
    if (dx_offscreen == NULL) {
        dx_make_offscreen(width, height);
        return;
    }
    if (dx_offscreen_fits(width, height)) return;
    dx_rebuild_offscreen(width, height);
}

void dx_rebuild_offscreen(int width, int height)
{
    if (dx_offscreen != NULL) gtk_widget_destroy(dx_offscreen);
    dx_offscreen = NULL;
    dx_view = NULL;
    dx_surface_clear();
    if (dx_make_offscreen(width, height) < 0 && dx_trace()) g_printerr("dxpopup: offscreen rebuild failed\n");
}

int dx_build_window(int width, int height)
{
    GtkWidget *window;
    GtkWidget *area;
    GtkCssProvider *css;

    if (dx_make_offscreen(width, height) < 0) return -1;
    area = gtk_drawing_area_new();
    gtk_widget_set_size_request(area, width, height);
    G_GNUC_BEGIN_IGNORE_DEPRECATIONS gtk_widget_set_double_buffered(area, FALSE);
    G_GNUC_END_IGNORE_DEPRECATIONS
    gtk_widget_set_can_focus(area, TRUE);
    gtk_widget_add_events(area, GDK_BUTTON_PRESS_MASK | GDK_POINTER_MOTION_MASK | GDK_BUTTON1_MOTION_MASK |
                                    GDK_SCROLL_MASK);
    g_signal_connect(area, "draw", G_CALLBACK(dx_on_draw), NULL);
    g_signal_connect_after(area, "realize", G_CALLBACK(dx_on_realize), NULL);
    g_signal_connect(area, "button-press-event", G_CALLBACK(dx_on_button), NULL);
    g_signal_connect(area, "button-release-event", G_CALLBACK(dx_on_button_release), NULL);
    g_signal_connect(area, "motion-notify-event", G_CALLBACK(dx_on_motion), NULL);
    g_signal_connect(area, "scroll-event", G_CALLBACK(dx_on_scroll), NULL);
    window = gtk_window_new(GTK_WINDOW_POPUP);
    /* GTK double-buffers through a client-side pixmap and flushes it with a
       window-sized CopyArea. Since the presented pixels are not drawn through
       GTK, that flush copied an empty pixmap over the menu on the first expose. */
    G_GNUC_BEGIN_IGNORE_DEPRECATIONS gtk_widget_set_double_buffered(window, FALSE);
    G_GNUC_END_IGNORE_DEPRECATIONS
    dx_argb = dx_try_argb(window);
    gtk_widget_add_events(window, GDK_SCROLL_MASK | GDK_BUTTON_PRESS_MASK | GDK_FOCUS_CHANGE_MASK);
    gtk_window_set_decorated(GTK_WINDOW(window), FALSE);
    gtk_window_set_resizable(GTK_WINDOW(window), TRUE);
    gtk_window_set_skip_taskbar_hint(GTK_WINDOW(window), TRUE);
    gtk_window_set_skip_pager_hint(GTK_WINDOW(window), TRUE);
    gtk_window_set_keep_above(GTK_WINDOW(window), TRUE);
    gtk_window_set_type_hint(GTK_WINDOW(window), GDK_WINDOW_TYPE_HINT_POPUP_MENU);
    gtk_window_set_accept_focus(GTK_WINDOW(window), TRUE);
    gtk_window_set_focus_on_map(GTK_WINDOW(window), TRUE);
    gtk_window_set_default_size(GTK_WINDOW(window), width, height);
    gtk_container_add(GTK_CONTAINER(window), area);
    g_signal_connect(window, "focus-out-event", G_CALLBACK(dx_on_focus_out), NULL);
    /* The window's own draw must be claimed too: GtkWindow paints its
       (transparent) background on every expose, and on a resize that erases the
       frame the presenter already put there — the menu blanked for as long as
       the next snapshot took. */
    g_signal_connect(window, "draw", G_CALLBACK(dx_on_draw), NULL);
    g_signal_connect_after(window, "realize", G_CALLBACK(dx_on_realize), NULL);
    g_signal_connect(window, "map-event", G_CALLBACK(dx_on_map), NULL);
    g_signal_connect(window, "unmap-event", G_CALLBACK(dx_on_unmap), NULL);
    g_signal_connect(window, "scroll-event", G_CALLBACK(dx_on_scroll), NULL);
    g_signal_connect(window, "button-press-event", G_CALLBACK(dx_on_button), NULL);
    g_signal_connect(window, "button-release-event", G_CALLBACK(dx_on_button_release), NULL);
    g_signal_connect(window, "key-press-event", G_CALLBACK(dx_on_key_press), NULL);
    gtk_window_set_focus(GTK_WINDOW(window), area);
    css = gtk_css_provider_new();
    gtk_css_provider_load_from_data(css, "window{background-color:transparent}", -1, NULL);
    gtk_style_context_add_provider_for_screen(gtk_widget_get_screen(window), GTK_STYLE_PROVIDER(css),
                                              GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
    g_object_unref(css);
    dx_area = area;
    dx_window = window;
    dx_window_width = width;
    dx_window_height = height;
    dx_target_width = width;
    dx_target_height = height;
    dx_pending_geometry = 0;
    dx_reload_pending = 0;
    dx_motion_x = -1;
    dx_motion_y = -1;
    dx_drag_active = 0;
    return 0;
}

const char *dx_after_seq(const char *html)
{
    const char *at = strstr(html, DX_SEQ_KEY);

    if (at == NULL) return NULL;
    at += strlen(DX_SEQ_KEY);
    while (g_ascii_isdigit(*at))
        at++;
    return at;
}

int dx_document_is(const char *html, int width, int height)
{
    if (html == NULL || dx_document_html == NULL || width != dx_document_width || height != dx_document_height)
        return 0;
    return dx_html_same(dx_document_html, html);
}

guint dx_document_seq_of(const char *html)
{
    const char *at = strstr(html, DX_SEQ_KEY);

    if (at == NULL) return 0;
    return (guint)strtoul(at + strlen(DX_SEQ_KEY), NULL, 10);
}

void dx_document_adopt_seq(const char *html)
{
    if (html == NULL) return;
    dx_document_seq = dx_document_seq_of(html);
    dx_document_seq_known = strstr(html, DX_SEQ_KEY) != NULL;
}

static void dx_load_html_mode(const char *html, int snapshot)
{
    if (dx_view == NULL || html == NULL) return;
    dx_load_done = 0;
    dx_load_snapshot = snapshot;
    webkit_web_view_load_html(dx_view, html, NULL);
    if (snapshot) dx_request_snapshot();
}

void dx_document_load(const char *html, int width, int height, int quiet, int snapshot)
{
    char *copy;
    int same;
    int reusable;

    if (html == NULL) return;
    same = dx_document_is(html, width, height);
    /* The resident WebView already holds this exact document at this layout;
       reloading it on cache adoption reloads WebKit and can publish a second,
       unnecessary snapshot. Only the sequence metadata changed. */
    reusable = same && quiet && !snapshot && dx_view != NULL && dx_load_done && dx_offscreen_fits(width, height);
    dx_reload_pending = 0;
    dx_fit_offscreen(width, height);
    if (!same) dx_surface_clear();
    copy = strdup(html);
    if (copy != NULL) {
        free(dx_document_html);
        dx_document_html = copy;
        dx_document_width = width;
        dx_document_height = height;
        dx_document_adopt_seq(html);
    }
    dx_document_epoch += 1;
    if (quiet) {
        dx_accept_seq = 0;
    } else {
        dx_pending_show = 1;
        dx_show_ready = 0;
        dx_snapshot_retries = 0;
        /* Sequence numbers are global, so a snapshot from the previous document
           is already rejected by seq != dx_snapshot_seq. Anything from this
           document must be accepted; a larger lower bound would drop it. */
        dx_accept_seq = 0;
        dx_show_timer_arm();
        if (dx_trace()) g_printerr("dxpopup: LOAD seq=%u %dx%d pending=1\n", dx_document_seq, width, height);
    }
    if (reusable && dx_trace())
        g_printerr("dxpopup: LOAD reused seq=%u %dx%d\n", dx_document_seq, width, height);
    else
        dx_load_html_mode(html, snapshot);
    if (!quiet) dx_request_focus();
}

void dx_set_document(const char *html, int width, int height)
{
    if (html == NULL) return;
    if (dx_cache_adopt(html, width, height)) return;
    dx_prefetch_release(html, width, height);
    dx_document_load(html, width, height, 0, 1);
}

void dx_load_html(const char *html) { dx_load_html_mode(html, 1); }

void dx_on_load_changed(WebKitWebView *view, WebKitLoadEvent event, gpointer data)
{
    (void)view;
    (void)data;
    if (event == WEBKIT_LOAD_FINISHED) {
        dx_load_done = 1;
        if (dx_load_snapshot || dx_snapshot_dirty) {
            dx_snapshot_dirty = 0;
            dx_request_snapshot();
        }
        dx_request_focus();
    }
}
