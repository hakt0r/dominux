#define _GNU_SOURCE

#include "popup_internal.h"

void dx_apply_job(const struct dx_job *job)
{
    switch (job->kind) {
    case DX_JOB_OPEN:
        dx_show_window(job);
        break;
    case DX_JOB_UPDATE:
        if (dx_trace()) g_printerr("dxpopup: UPDATE %dx%d\n", dx_target_width, dx_target_height);
        dx_set_document(job->html, dx_target_width > 0 ? dx_target_width : dx_window_width,
                        dx_target_height > 0 ? dx_target_height : dx_window_height);
        break;
    case DX_JOB_MOVE:
        dx_place_window(job->x, job->y, job->width, job->height);
        break;
    case DX_JOB_EVAL:
        dx_eval(job->html);
        break;
    case DX_JOB_GRAB:
        dx_modal = job->x != 0;
        if (dx_modal)
            dx_grab_seat();
        else
            dx_ungrab_seat();
        break;
    case DX_JOB_SHOW:
        dx_presented = 1;
        if (dx_window != NULL && !dx_window_visible()) {
            dx_pending_show = 0;
            dx_show_ready = 0;
            dx_show_timer_stop();
            gtk_widget_show_all(dx_window);
            dx_request_focus();
        }
        if (dx_trace()) g_printerr("dxpopup: SHOW-JOB mapped=%d\n", dx_window_visible());
        break;
    case DX_JOB_CLOSE:
        if (dx_trace()) g_printerr("dxpopup: CLOSE visible=%d\n", dx_window_visible());
        dx_hide_window();
        dx_prefetch_pump();
        break;
    case DX_JOB_PREFETCH:
        dx_prefetch_window(job);
        break;
    }
}

/* A depth-32 visual is what turns the popup's CSS corners into real alpha
   instead of black pixels. Without one the window stays opaque. */

int dx_window_visible(void) { return dx_window != NULL && gtk_widget_get_mapped(dx_window); }

void dx_show_timer_arm(void)
{
    if (dx_show_timer == 0) dx_show_timer = g_timeout_add(250, dx_show_timeout, NULL);
}

void dx_show_timer_stop(void)
{
    if (dx_show_timer != 0) {
        g_source_remove(dx_show_timer);
        dx_show_timer = 0;
    }
}

void dx_show_window(const struct dx_job *job)
{
    int fresh;

    int width = job->width;
    int height = job->height;
    /* A close job for the previous menu may still be ahead of this one in the
       queue; the flag must be set when the open is applied, not when queued. */
    pthread_mutex_lock(&dx_lock);
    dx_open_flag = 1;
    pthread_mutex_unlock(&dx_lock);
    if (dx_modal || dx_keyboard_grabbed || dx_pointer_grabbed) dx_ungrab_seat();
    dx_modal = 0;
    if (dx_window == NULL && dx_build_window(job->width, job->height) < 0) return;
    dx_prefetch_release(job->html, job->width, job->height);
    if (dx_cache_has(job->html, job->width, job->height)) {
        dx_pending_geometry = 0;
        dx_apply_geometry(job->x, job->y, job->width, job->height);
        if (dx_cache_adopt(job->html, job->width, job->height)) {
            if (dx_trace()) g_printerr("dxpopup: OPEN cached %dx%d\n", job->width, job->height);
            return;
        }
    }
    fresh = !dx_document_is(job->html, job->width, job->height);
    if (!fresh) dx_document_adopt_seq(job->html);
    /* A resident view settled at its reported size, which may differ from the
       model estimate; re-show it exactly as it was drawn. */
    if (!fresh && dx_window_width > 0 && dx_window_height > 0) {
        width = dx_window_width;
        height = dx_window_height;
    }
    dx_pending_geometry = 0;
    dx_apply_geometry(job->x, job->y, width, height);
    /* Realised, not mapped: the client needs the popup's XID before a frame can
       be announced, and the window must stay uncomposited until that Present
       lands. Realising here lets the first snapshot be announced at once
       instead of after the 250 ms show fallback. */
    if (!gtk_widget_get_realized(dx_window)) gtk_widget_realize(dx_window);
    if (!fresh && dx_surface != NULL && dx_surface_fits_target(dx_surface)) {
        if (dx_trace())
            g_printerr("dxpopup: OPEN resident %dx%d seq=%u\n", dx_window_width, dx_window_height, dx_surface_seq);
        dx_show_now();
        return;
    }
    if (!fresh) {
        /* Prefetched: the snapshot may still be in flight. Wait for it instead of
           loading the same document a second time; the frame is announced as
           soon as the renderer hands it over. */
        dx_pending_show = 1;
        dx_show_ready = 0;
        dx_snapshot_retries = 0;
        dx_accept_seq = dx_snapshot_seq;
        dx_show_timer_arm();
        if (!dx_snapshot_busy) dx_request_snapshot();
        if (dx_trace()) g_printerr("dxpopup: OPEN prefetched %dx%d waiting for snapshot\n", width, height);
        return;
    }
    if (!dx_window_visible()) dx_surface_clear();
    if (dx_trace()) g_printerr("dxpopup: OPEN fresh %dx%d pending=%d\n", width, height, dx_pending_show);
    dx_set_document(job->html, job->width, job->height);
}

void dx_show_now(void)
{
    if (dx_window == NULL || dx_surface == NULL) return;
    dx_pending_show = 0;
    dx_show_ready = 0;
    dx_show_timer_stop();
    /* Realised, not mapped: the client needs the XID to present into, and the
       window must not be composited before that Present lands. */
    if (!gtk_widget_get_realized(dx_window)) gtk_widget_realize(dx_window);
    if (!dx_surface_fits_target(dx_surface)) {
        /* The accepted snapshot belongs to another layout. Presenting it would
           put a scaled or truncated frame on screen, so wait for one this
           window can show instead. */
        dx_pending_show = 1;
        dx_show_ready = 0;
        dx_accept_seq = 0;
        dx_show_timer_arm();
        if (!dx_snapshot_busy) dx_request_snapshot();
        return;
    }
    /* A remapped window has no retained pixels below or above a partial band.
       A prefetch already captured this surface; copying it again would put a
       full-frame memcpy back on the click path. */
    if (!dx_frame_changed || dx_frame_seq != dx_surface_seq || dx_frame_width != dx_target_width ||
        dx_frame_height != dx_target_height)
        dx_frame_capture(1);
    dx_frame_announce();
    if (dx_presented && !dx_window_visible()) {
        gtk_widget_show_all(dx_window);
        dx_request_focus();
    }
    if (dx_trace())
        g_printerr("dxpopup: SHOW mapped=%d presented=%d %dx%d seq=%u\n", dx_window_visible(), dx_presented,
                   dx_window_width, dx_window_height, dx_surface_seq);
}

gboolean dx_show_timeout(gpointer data)
{
    (void)data;
    dx_show_timer = 0;
    if (dx_pending_show == 0) return G_SOURCE_REMOVE;
    if (dx_trace())
        g_printerr("dxpopup: SHOW-FALLBACK surface=%d pending=%d ready=%d\n", dx_surface != NULL, dx_pending_show,
                   dx_show_ready);
    dx_accept_seq = 0;
    dx_request_snapshot();
    if (dx_surface == NULL) {
        dx_show_timer_arm();
        return G_SOURCE_REMOVE;
    }
    dx_show_ready = 1;
    if (dx_window_visible()) {
        dx_pending_show = 0;
        dx_frame_announce();
    } else
        dx_show_now();
    return G_SOURCE_REMOVE;
}



void dx_apply_geometry(int x, int y, int width, int height)
{
    if (dx_window == NULL || dx_area == NULL || dx_offscreen == NULL) return;
    if (width <= 0) width = 1;
    if (height <= 0) height = 1;
    if (x < 0 && y < 0) dx_center_window(&x, &y, width, height);
    gtk_window_resize(GTK_WINDOW(dx_window), width, height);
    gtk_widget_set_size_request(dx_area, width, height);
    gtk_window_resize(GTK_WINDOW(dx_offscreen), width, height);
    gtk_widget_set_size_request(GTK_WIDGET(dx_view), width, height);
    gtk_widget_queue_resize(GTK_WIDGET(dx_view));
    gtk_window_move(GTK_WINDOW(dx_window), x, y);
    dx_window_x = x;
    dx_window_y = y;
    dx_window_width = width;
    dx_window_height = height;
    dx_target_width = width;
    dx_target_height = height;
    dx_pending_geometry = 0;
    dx_reload_pending = 0;
    dx_present_invalidate();
}

void dx_apply_visible_geometry(int x, int y, int width, int height)
{
    GdkWindow *gdk;

    if (dx_window == NULL || dx_area == NULL) return;
    if (width <= 0) width = 1;
    if (height <= 0) height = 1;
    if (x < 0 && y < 0) dx_center_window(&x, &y, width, height);
    gtk_widget_set_size_request(dx_area, width, height);
    gtk_window_resize(GTK_WINDOW(dx_window), width, height);
    gtk_window_move(GTK_WINDOW(dx_window), x, y);
    gdk = gtk_widget_get_window(dx_window);
    if (gdk != NULL) {
        gdk_window_move_resize(gdk, x, y, width, height);
        gdk_display_flush(gdk_window_get_display(gdk));
    }
    dx_window_x = x;
    dx_window_y = y;
    dx_window_width = width;
    dx_window_height = height;
    dx_target_width = width;
    dx_target_height = height;
}

static void dx_commit_hide(void)
{
    if (dx_focus_timer != 0) {
        g_source_remove(dx_focus_timer);
        dx_focus_timer = 0;
    }
    dx_closing = 1;
    dx_presented = 0;
    dx_ungrab_seat();
    if (dx_window != NULL && gtk_widget_get_visible(dx_window)) gtk_widget_hide(dx_window);
    dx_catcher_hide();
    dx_closing = 0;
}

void dx_commit_geometry(void)
{
    int x = dx_pending_x;
    int y = dx_pending_y;
    int width = dx_pending_width;
    int height = dx_pending_height;
    int was_visible;

    if (dx_window == NULL || dx_surface == NULL || !dx_surface_fits_target(dx_surface)) return;
    was_visible = dx_window_visible();
    dx_pending_geometry = 0;
    if (was_visible) dx_commit_hide();
    dx_apply_visible_geometry(x, y, width, height);
    dx_shape_sync();
    if (dx_trace())
        g_printerr("dxpopup: COMMIT %dx%d at %d,%d\n", width, height, x, y);
}

static gboolean dx_reload_idle_cb(gpointer data)
{
    (void)data;
    if (!dx_reload_pending) return G_SOURCE_REMOVE;
    dx_reload_pending = 0;
    if (dx_document_html != NULL) dx_load_html(dx_document_html);
    return G_SOURCE_REMOVE;
}

void dx_place_window(int x, int y, int width, int height)
{
    int size_changed;

    if (width <= 0 || height <= 0) return;
    if (dx_pending_geometry && x == dx_pending_x && y == dx_pending_y && width == dx_pending_width &&
        height == dx_pending_height) {
        dx_commit_geometry();
        return;
    }
    if (!dx_pending_geometry && x == dx_window_x && y == dx_window_y && width == dx_window_width &&
        height == dx_window_height) {
        if (dx_trace()) g_printerr("dxpopup: MOVE %dx%d (unchanged)\n", width, height);
        return;
    }
    if (x == dx_window_x && y == dx_window_y && width == dx_window_width && height == dx_window_height) {
        dx_pending_geometry = 0;
        dx_target_width = dx_window_width;
        dx_target_height = dx_window_height;
        return;
    }
    size_changed = width != dx_target_width || height != dx_target_height;
    dx_pending_geometry = 1;
    dx_pending_x = x;
    dx_pending_y = y;
    dx_pending_width = width;
    dx_pending_height = height;
    if (size_changed) {
        dx_target_width = width;
        dx_target_height = height;
        if (!dx_offscreen_fits(width, height))
            dx_rebuild_offscreen(width, height);
        else
            dx_surface_clear();
        dx_document_width = width;
        dx_document_height = height;
        dx_accept_seq = dx_snapshot_seq + 1;
        /* An update queued straight after the move supersedes the old document;
           reloading it first would publish a frame of stale content. */
        dx_reload_pending = 1;
        g_idle_add_full(G_PRIORITY_DEFAULT_IDLE + 10, dx_reload_idle_cb, NULL, NULL);
        if (dx_pending_show == 2) {
            dx_show_ready = 1;
            dx_snapshot_retries = 0;
        }
        if (dx_trace())
            g_printerr("dxpopup: MOVE target %dx%d at %d,%d ready=%d accept>=%u\n", width, height, x, y,
                       dx_show_ready, dx_accept_seq);
        return;
    }
    if (dx_trace()) g_printerr("dxpopup: MOVE pending %dx%d at %d,%d\n", width, height, x, y);
}

void dx_hide_window(void)
{
    dx_closing = 1;
    dx_pending_show = 0;
    dx_show_ready = 0;
    dx_presented = 0;
    dx_drag_active = 0;
    dx_modal = 0;
    if (dx_focus_timer != 0) {
        g_source_remove(dx_focus_timer);
        dx_focus_timer = 0;
    }
    if (dx_show_timer != 0) {
        g_source_remove(dx_show_timer);
        dx_show_timer = 0;
    }
    dx_ungrab_seat();
    if (dx_window != NULL) gtk_widget_hide(dx_window);
    dx_catcher_hide();
    dx_reload_pending = 0;
    if (dx_pending_geometry) {
        dx_pending_geometry = 0;
        dx_target_width = dx_window_width;
        dx_target_height = dx_window_height;
        dx_document_width = 0;
        dx_document_height = 0;
    }
    dx_restore_focus();
    dx_closing = 0;
    pthread_mutex_lock(&dx_lock);
    dx_open_flag = 0;
    pthread_mutex_unlock(&dx_lock);
}

void dx_destroy_all(void)
{
    /* Detach every pointer first: destroying a widget runs pending draw/idle
       callbacks, and they must not see a freed surface or a half-destroyed
       area. */
    cairo_surface_t *surface = dx_surface;
    cairo_surface_t *present = dx_present;
    GtkWidget *window = dx_window;
    GtkWidget *offscreen = dx_offscreen;
    dx_modal = 0;
    dx_ungrab_seat();
    dx_catcher_hide();
    if (dx_focus_watch != NULL) {
        gdk_window_remove_filter(dx_focus_watch, dx_focus_filter, NULL);
        dx_focus_watch = NULL;
    }
    if (dx_job_source != 0) {
        g_source_remove(dx_job_source);
        dx_job_source = 0;
    }
    if (dx_wheel_source != 0) {
        g_source_remove(dx_wheel_source);
        dx_wheel_source = 0;
    }
    if (dx_wheel_channel != NULL) {
        g_io_channel_unref(dx_wheel_channel);
        dx_wheel_channel = NULL;
    }
    if (dx_wheel_display != NULL) {
        XCloseDisplay(dx_wheel_display);
        dx_wheel_display = NULL;
    }
    dx_window = NULL;
    dx_area = NULL;
    dx_offscreen = NULL;
    dx_view = NULL;
    dx_surface = NULL;
    dx_present = NULL;
    if (window != NULL) gtk_widget_destroy(window);
    if (offscreen != NULL) gtk_widget_destroy(offscreen);
    if (present != NULL) cairo_surface_destroy(present);
    if (surface != NULL) cairo_surface_destroy(surface);
    free(dx_document_html);
    dx_document_html = NULL;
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
    g_free(dx_frame_last);
    dx_frame_last = NULL;
    dx_frame_last_width = 0;
    dx_frame_last_height = 0;
    dx_frame_last_stride = 0;
    dx_document_width = 0;
    dx_document_height = 0;
    dx_drag_active = 0;
    dx_surface_seq = 0;
    dx_present_width = 0;
    dx_present_height = 0;
    dx_present_seq = 0;
    dx_accept_seq = 0;
    dx_document_seq = 0;
    dx_document_seq_known = 0;
    dx_snapshot_busy = 0;
    dx_snapshot_dirty = 0;
    dx_window_width = 0;
    dx_window_height = 0;
    dx_window_x = 0;
    dx_window_y = 0;
    dx_target_width = 0;
    dx_target_height = 0;
    dx_pending_geometry = 0;
    dx_pending_x = 0;
    dx_pending_y = 0;
    dx_pending_width = 0;
    dx_pending_height = 0;
    dx_reload_pending = 0;
    dx_view_width = 0;
    dx_view_height = 0;
    dx_snapshot_seq += 1;
    dx_show_timer_stop();
    dx_prefetch_queue_clear();
    dx_cache_clear();
    dx_document_epoch += 1;
    dx_load_done = 0;
    dx_load_snapshot = 1;
    pthread_mutex_lock(&dx_lock);
    dx_open_flag = 0;
    pthread_mutex_unlock(&dx_lock);
}
