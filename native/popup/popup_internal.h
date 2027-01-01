#ifndef DOMINUX_POPUP_INTERNAL_H
#define DOMINUX_POPUP_INTERNAL_H

#include "popup.h"

#include <X11/Xutil.h>
#include <errno.h>
#include <fcntl.h>
#include <gdk/gdkx.h>
#include <glib-unix.h>
#include <gtk/gtk.h>
#include <jsc/jsc.h>
#include <limits.h>
#include <poll.h>
#include <pthread.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/eventfd.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>
#include <webkit2/webkit2.h>

#define DX_POPUP_HANDLER "dominux"
#define DX_POPUP_SLOTS 16
#define DX_POPUP_SLOT_BYTES 8192

enum dx_job_kind {
    DX_JOB_OPEN,
    DX_JOB_UPDATE,
    DX_JOB_MOVE,
    DX_JOB_CLOSE,
    DX_JOB_EVAL,
    DX_JOB_GRAB,
    DX_JOB_SHOW,
    DX_JOB_PREFETCH
};

struct dx_job {
    enum dx_job_kind kind;
    char *html;
    int x;
    int y;
    int width;
    int height;
    struct dx_job *next;
};

extern pthread_mutex_t dx_lock;
extern struct dx_job *dx_jobs_head;
extern struct dx_job *dx_jobs_tail;
extern int dx_event_fd;
extern int dx_job_fd;
extern guint dx_job_source;
extern int dx_started;
extern int dx_open_flag;
extern char dx_slots[DX_POPUP_SLOTS][DX_POPUP_SLOT_BYTES];
extern unsigned int dx_slot_head;
extern unsigned int dx_slot_count;
extern GtkWidget *dx_window;
extern GtkWidget *dx_area;
extern GtkWidget *dx_offscreen;
extern WebKitWebView *dx_view;
extern cairo_surface_t *dx_surface;
extern guint dx_surface_seq;
extern cairo_surface_t *dx_present;
extern int dx_present_width;
extern int dx_present_height;
extern guint dx_present_seq;
extern unsigned char *dx_frame_data;
extern int dx_frame_width;
extern int dx_frame_height;
extern int dx_frame_stride;
extern int dx_frame_top;
extern guint dx_frame_seq;
extern int dx_frame_changed;
extern unsigned char *dx_frame_last;
extern int dx_frame_last_width;
extern int dx_frame_last_height;
extern int dx_frame_last_stride;
extern guint dx_accept_seq;
extern int dx_snapshot_retries;
extern guint dx_document_seq;
extern int dx_document_seq_known;
extern guint dx_snapshot_seq;
extern int dx_snapshot_busy;
extern int dx_snapshot_dirty;
extern int dx_window_width;
extern int dx_window_height;
extern int dx_window_x;
extern int dx_window_y;
extern int dx_target_width;
extern int dx_target_height;
extern int dx_pending_geometry;
extern int dx_pending_x;
extern int dx_pending_y;
extern int dx_pending_width;
extern int dx_pending_height;
extern int dx_reload_pending;
extern int dx_view_width;
extern int dx_view_height;
extern char *dx_document_html;
extern int dx_document_width;
extern int dx_document_height;
extern int dx_trace_flag;
extern gint64 dx_snapshot_started;
extern int dx_argb;
extern int dx_pending_show;
extern int dx_presented;
extern int dx_load_done;
extern int dx_load_snapshot;
extern int dx_show_ready;
extern guint dx_show_timer;
extern int dx_closing;
extern guint dx_focus_idle;
extern guint dx_focus_timer;
extern GdkWindow *dx_focus_watch;
extern Display *dx_wheel_display;
extern GIOChannel *dx_wheel_channel;
extern guint dx_wheel_source;
extern Window dx_catcher;
extern Window dx_prior_focus;
extern int dx_prior_focus_valid;
extern int dx_modal;
extern int dx_keyboard_grabbed;
extern int dx_pointer_grabbed;
extern Cursor dx_blank_cursor;
extern Display *dx_blank_cursor_display;
extern int dx_motion_x;
extern int dx_motion_y;
extern int dx_drag_active;

void dx_destroy_all(void);
void dx_hide_window(void);
void dx_load_html(const char *html);
void dx_document_load(const char *html, int width, int height, int quiet, int snapshot);
void dx_set_document(const char *html, int width, int height);
void dx_document_adopt_seq(const char *html);
int dx_document_is(const char *html, int width, int height);
int dx_html_same(const char *a, const char *b);
int dx_cache_has(const char *html, int width, int height);
cairo_surface_t *dx_cache_take(const char *html, int width, int height);
void dx_cache_store(const char *html, int width, int height, cairo_surface_t *surface);
void dx_cache_clear(void);
int dx_cache_adopt(const char *html, int width, int height);
int dx_prefetch_ready(const char *html, int width, int height);
int dx_prefetch_current(void);
void dx_prefetch_pump(void);
void dx_prefetch_pump_soon(void);
void dx_prefetch_cancel(void);
void dx_prefetch_release(const char *html, int width, int height);
void dx_prefetch_queue_clear(void);
int dx_ensure_thread(void);
int dx_build_window(int width, int height);
int dx_make_offscreen(int width, int height);
void dx_rebuild_offscreen(int width, int height);
void dx_fit_offscreen(int width, int height);
int dx_try_argb(GtkWidget *window);
void dx_prefetch_window(const struct dx_job *job);
int dx_window_visible(void);
void dx_apply_geometry(int x, int y, int width, int height);
void dx_apply_visible_geometry(int x, int y, int width, int height);
void dx_commit_geometry(void);
void dx_place_window(int x, int y, int width, int height);
void dx_show_window(const struct dx_job *job);
void dx_show_now(void);
void dx_show_timer_arm(void);
void dx_show_timer_stop(void);
gboolean dx_show_timeout(gpointer data);
void dx_apply_job(const struct dx_job *job);
/* The eventfd helpers below expect dx_lock to be held by the caller. */
int dx_event_fd_locked(void);
int dx_job_fd_locked(void);
void dx_event_fd_signal(void);
void dx_event_fd_clear(void);
void dx_drain_jobs(void);
void *dx_popup_main(void *data);
int dx_is_open(void);
gboolean dx_on_focus_out(GtkWidget *window, GdkEvent *event, gpointer data);
GdkFilterReturn dx_focus_filter(GdkXEvent *xevent, GdkEvent *event, gpointer data);
void dx_scroll_by(int direction);
void dx_watch_focus(void);
void dx_watch_wheel(Window xid);
gboolean dx_on_wheel_io(GIOChannel *channel, GIOCondition cond, gpointer data);
void dx_schedule_focus_check(void);
Display *dx_xdisplay(void);
Window dx_popup_xid(void);
gboolean dx_on_key_press(GtkWidget *window, GdkEventKey *event, gpointer data);
void dx_on_message(WebKitUserContentManager *manager, WebKitJavascriptResult *result, gpointer data);
void dx_push_message(const char *text);
void dx_on_load_changed(WebKitWebView *view, WebKitLoadEvent event, gpointer data);
void dx_request_snapshot(void);
gboolean dx_snapshot_idle(gpointer data);
void dx_on_snapshot(GObject *source, GAsyncResult *result, gpointer data);
void dx_surface_store(cairo_surface_t *surface);
void dx_surface_clear(void);
void dx_frame_clear(void);
void dx_shape_sync(void);
int dx_surface_fits_target(cairo_surface_t *surface);
void dx_present_invalidate(void);
gboolean dx_on_draw(GtkWidget *widget, cairo_t *cr, gpointer data);
void dx_frame_capture(int force_full);
void dx_frame_announce(void);
cairo_surface_t *dx_composite_frame(void);
gboolean dx_on_button(GtkWidget *widget, GdkEventButton *event, gpointer data);
gboolean dx_on_button_release(GtkWidget *widget, GdkEventButton *event, gpointer data);
gboolean dx_on_motion(GtkWidget *widget, GdkEventMotion *event, gpointer data);
gboolean dx_on_scroll(GtkWidget *widget, GdkEventScroll *event, gpointer data);
void dx_hit(double x, double y, const char *kind);
void dx_eval(const char *script);
void dx_on_eval_done(GObject *source, GAsyncResult *result, gpointer data);
void dx_grab_seat(void);
void dx_ungrab_seat(void);
void dx_catcher_show(void);
void dx_catcher_hide(void);
void dx_focus_window(void);
void dx_request_focus(void);
int dx_window_is_popup(Window window);
Window dx_current_focus(void);
Window dx_pointer_child(void);
int dx_focus_lost(void);
void dx_remember_focus(void);
void dx_restore_focus(void);
gboolean dx_focus_idle_cb(gpointer data);
gboolean dx_focus_check_cb(gpointer data);
gboolean dx_on_map(GtkWidget *widget, GdkEvent *event, gpointer data);
gboolean dx_on_unmap(GtkWidget *widget, GdkEvent *event, gpointer data);
void dx_pin_background(GtkWidget *widget);
void dx_on_realize(GtkWidget *widget, gpointer data);
void dx_json_escape(char *out, size_t capacity, const char *text);
void dx_center_window(int *x, int *y, int width, int height);
int dx_push_job(enum dx_job_kind kind, const char *html, int x, int y, int width, int height);
int dx_trace(void);
extern int dx_offscreen_fits(int width, int height);
extern int dx_document_epoch;
extern int dx_snapshot_epoch;
const char *dx_after_seq(const char *html);
guint dx_document_seq_of(const char *html);
void dx_catcher_ensure(void);
int dx_surface_image(cairo_surface_t *surface);
int dx_surface_width(cairo_surface_t *surface);
int dx_surface_height(cairo_surface_t *surface);
int dx_surface_blank(cairo_surface_t *surface);
int dx_popup_outside(const GdkEventButton *event);
int dx_point_outside_popup(const XButtonEvent *button);
int dx_size_report_for_document(const char *text);
void dx_fd_signal(int fd);
void dx_fd_clear(int fd);

#endif
