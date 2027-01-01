#define _GNU_SOURCE

#include "popup_internal.h"

/* The accessibility bridge registers with an AT-SPI bus this session does not
   run; libatk-bridge then segfaults in spi_register_object_to_path() the first
   time a toplevel is shown. Nothing here is accessible anyway. */
__attribute__((constructor)) static void dx_disable_a11y_bridge(void)
{
    setenv("NO_AT_BRIDGE", "1", 0);
    setenv("GTK_A11Y", "none", 0);
    /* The popup draws its own pixels at the session scale (the kit multiplies
       every metric), so GTK must not multiply them a second time. */
    setenv("GDK_SCALE", "1", 0);
    setenv("GDK_DPI_SCALE", "1", 0);
}

pthread_mutex_t dx_lock = PTHREAD_MUTEX_INITIALIZER;
struct dx_job *dx_jobs_head;
struct dx_job *dx_jobs_tail;
int dx_event_fd = -1;
int dx_job_fd = -1;
guint dx_job_source;
int dx_started;
int dx_open_flag;
char dx_slots[DX_POPUP_SLOTS][DX_POPUP_SLOT_BYTES];
unsigned int dx_slot_head;
unsigned int dx_slot_count;
GtkWidget *dx_window;
GtkWidget *dx_area;
GtkWidget *dx_offscreen;
WebKitWebView *dx_view;
cairo_surface_t *dx_surface;
guint dx_surface_seq;
cairo_surface_t *dx_present;
int dx_present_width;
int dx_present_height;
guint dx_present_seq;
unsigned char *dx_frame_data;
int dx_frame_width;
int dx_frame_height;
int dx_frame_stride;
int dx_frame_top;
guint dx_frame_seq;
int dx_frame_changed;
unsigned char *dx_frame_last;
int dx_frame_last_width;
int dx_frame_last_height;
int dx_frame_last_stride;
guint dx_accept_seq;
int dx_snapshot_retries;
guint dx_document_seq;
int dx_document_seq_known;
guint dx_snapshot_seq;
int dx_snapshot_busy;
int dx_snapshot_dirty;
int dx_window_width;
int dx_window_height;
int dx_window_x;
int dx_window_y;
int dx_target_width;
int dx_target_height;
int dx_pending_geometry;
int dx_pending_x;
int dx_pending_y;
int dx_pending_width;
int dx_pending_height;
int dx_reload_pending;
/* The layout size of the offscreen WebView. A hidden WebView keeps the layout
   it was last shown at, so this is what its snapshots will measure. */
int dx_view_width;
int dx_view_height;
char *dx_document_html;
int dx_document_width;
int dx_document_height;
int dx_trace_flag = -1;
gint64 dx_snapshot_started;
int dx_argb;
int dx_pending_show;
/* Set once the client has presented the current document's pixels: only then
   may the window be mapped, or the compositor would draw it empty. */
int dx_presented;
int dx_load_done;
int dx_load_snapshot = 1;
int dx_document_epoch;
int dx_snapshot_epoch;
int dx_show_ready;
guint dx_show_timer;
int dx_closing;
guint dx_focus_idle;
guint dx_focus_timer;
GdkWindow *dx_focus_watch;
Display *dx_wheel_display;
GIOChannel *dx_wheel_channel;
guint dx_wheel_source;
/* Sits under the popup and over every ordinary window, from the popup's top
   edge down, so a click anywhere outside the menu dismisses it while the bar
   strip above stays clickable. */
Window dx_catcher;
Window dx_prior_focus;
int dx_prior_focus_valid;
int dx_modal;
int dx_keyboard_grabbed;
int dx_pointer_grabbed;
Cursor dx_blank_cursor;
Display *dx_blank_cursor_display;

int dx_trace(void)
{
    if (dx_trace_flag < 0) dx_trace_flag = getenv("DOMINUX_POPUP_TRACE") != NULL;
    return dx_trace_flag;
}

int dx_motion_x = -1;
int dx_motion_y = -1;
int dx_drag_active;

void dx_fd_signal(int fd)
{
    uint64_t one = 1;
    ssize_t written;

    if (fd < 0) return;
    do {
        written = write(fd, &one, sizeof(one));
    } while (written < 0 && errno == EINTR);
}

void dx_fd_clear(int fd)
{
    uint64_t value;
    ssize_t got;

    if (fd < 0) return;
    do {
        got = read(fd, &value, sizeof(value));
    } while (got < 0 && errno == EINTR);
}

int dx_event_fd_locked(void)
{
    if (dx_event_fd < 0) dx_event_fd = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
    return dx_event_fd;
}

int dx_job_fd_locked(void)
{
    if (dx_job_fd < 0) dx_job_fd = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
    return dx_job_fd;
}

void dx_event_fd_signal(void)
{
    dx_fd_signal(dx_event_fd_locked());
}

void dx_event_fd_clear(void)
{
    dx_fd_clear(dx_event_fd);
}

__attribute__((destructor)) static void dx_popup_unload(void)
{
    if (dx_event_fd >= 0) close(dx_event_fd);
    if (dx_job_fd >= 0) close(dx_job_fd);
    dx_event_fd = -1;
    dx_job_fd = -1;
}

int dx_ensure_thread(void)
{
    pthread_t thread;
    int start = 0;
    int rc;

    pthread_mutex_lock(&dx_lock);
    if (!dx_started) {
        if (dx_event_fd_locked() < 0 || dx_job_fd_locked() < 0) {
            pthread_mutex_unlock(&dx_lock);
            return -1;
        }
        dx_started = 1;
        start = 1;
    }
    pthread_mutex_unlock(&dx_lock);
    if (!start) return 0;
    rc = pthread_create(&thread, NULL, dx_popup_main, NULL);
    if (rc != 0) {
        pthread_mutex_lock(&dx_lock);
        dx_started = 0;
        pthread_mutex_unlock(&dx_lock);
        errno = rc;
        return -1;
    }
    pthread_detach(thread);
    return 0;
}

int dx_popup_open(const char *html, int x, int y, int width, int height)
{
    if (html == NULL || width <= 0 || height <= 0) {
        errno = EINVAL;
        return -1;
    }
    pthread_mutex_lock(&dx_lock);
    dx_open_flag = 1;
    dx_slot_head = 0;
    dx_slot_count = 0;
    dx_event_fd_clear();
    pthread_mutex_unlock(&dx_lock);
    if (dx_ensure_thread() < 0) {
        pthread_mutex_lock(&dx_lock);
        dx_open_flag = 0;
        pthread_mutex_unlock(&dx_lock);
        return -1;
    }
    if (dx_push_job(DX_JOB_OPEN, html, x, y, width, height) < 0) {
        pthread_mutex_lock(&dx_lock);
        dx_open_flag = 0;
        pthread_mutex_unlock(&dx_lock);
        return -1;
    }
    return 0;
}

int dx_popup_prefetch(const char *html, int width, int height)
{
    if (html == NULL || width <= 0 || height <= 0) {
        errno = EINVAL;
        return -1;
    }
    if (dx_ensure_thread() < 0) return -1;
    return dx_push_job(DX_JOB_PREFETCH, html, 0, 0, width, height);
}

int dx_popup_update(const char *html)
{
    if (html == NULL) {
        errno = EINVAL;
        return -1;
    }
    return dx_push_job(DX_JOB_UPDATE, html, 0, 0, 0, 0);
}

int dx_popup_move(int x, int y, int width, int height)
{
    if (width <= 0 || height <= 0) {
        errno = EINVAL;
        return -1;
    }
    /* Queued like update/eval: FIFO job ordering applies the move before any
       later operation while the caller (the bar thread) never blocks. */
    return dx_push_job(DX_JOB_MOVE, NULL, x, y, width, height);
}

int dx_popup_eval(const char *script)
{
    if (script == NULL) {
        errno = EINVAL;
        return -1;
    }
    return dx_push_job(DX_JOB_EVAL, script, 0, 0, 0, 0);
}

int dx_popup_grab(int enable) { return dx_push_job(DX_JOB_GRAB, NULL, enable != 0, 0, 0, 0); }

int dx_popup_show(void) { return dx_push_job(DX_JOB_SHOW, NULL, 0, 0, 0, 0) < 0 ? -1 : 0; }

int dx_popup_close(void)
{
    int started;

    pthread_mutex_lock(&dx_lock);
    started = dx_started;
    dx_open_flag = 0;
    dx_slot_head = 0;
    dx_slot_count = 0;
    dx_event_fd_clear();
    pthread_mutex_unlock(&dx_lock);
    if (!started) return 0;
    return dx_push_job(DX_JOB_CLOSE, NULL, 0, 0, 0, 0) < 0 ? -1 : 0;
}

int dx_popup_poll(char *buffer, int capacity)
{
    unsigned int index;
    size_t length;

    if (buffer == NULL || capacity <= 0) {
        errno = EINVAL;
        return -1;
    }
    pthread_mutex_lock(&dx_lock);
    if (dx_slot_count == 0) {
        dx_event_fd_clear();
        pthread_mutex_unlock(&dx_lock);
        return 0;
    }
    index = dx_slot_head;
    length = strlen(dx_slots[index]);
    if (length >= (size_t)capacity) {
        dx_slot_head = (dx_slot_head + 1) % DX_POPUP_SLOTS;
        dx_slot_count -= 1;
        if (dx_slot_count == 0) dx_event_fd_clear();
        pthread_mutex_unlock(&dx_lock);
        errno = EMSGSIZE;
        return -1;
    }
    memcpy(buffer, dx_slots[index], length + 1);
    dx_slot_head = (dx_slot_head + 1) % DX_POPUP_SLOTS;
    dx_slot_count -= 1;
    if (dx_slot_count == 0) dx_event_fd_clear();
    pthread_mutex_unlock(&dx_lock);
    return (int)length;
}

int dx_popup_alive(void)
{
    int open;

    pthread_mutex_lock(&dx_lock);
    open = dx_open_flag;
    pthread_mutex_unlock(&dx_lock);
    return open;
}

static gboolean dx_on_job_fd(gint fd, GIOCondition cond, gpointer data)
{
    (void)data;
    dx_fd_clear(fd);
    dx_drain_jobs();
    return (cond & (G_IO_HUP | G_IO_ERR | G_IO_NVAL)) == 0 ? G_SOURCE_CONTINUE : G_SOURCE_REMOVE;
}

void *dx_popup_main(void *data)
{
    GMainLoop *loop;

    (void)data;
    /* The popup speaks core input: dominux's XI2 path never surfaces wheel
       buttons to GDK, and the focus filter already reads core FocusIn/Out. */
    G_GNUC_BEGIN_IGNORE_DEPRECATIONS gdk_disable_multidevice();
    G_GNUC_END_IGNORE_DEPRECATIONS
    if (!gtk_init_check(NULL, NULL)) {
        pthread_mutex_lock(&dx_lock);
        dx_open_flag = 0;
        dx_started = 0;
        pthread_mutex_unlock(&dx_lock);
        return NULL;
    }
    {
        GtkSettings *settings = gtk_settings_get_default();
        if (settings != NULL) g_object_set(settings, "gtk-overlay-scrolling", FALSE, NULL);
    }
    loop = g_main_loop_new(NULL, FALSE);
    if (loop == NULL) return NULL;
    dx_job_source = g_unix_fd_add(dx_job_fd, G_IO_IN | G_IO_HUP | G_IO_ERR, dx_on_job_fd, NULL);
    g_main_loop_run(loop);
    g_main_loop_unref(loop);
    dx_destroy_all();
    return NULL;
}

int dx_is_open(void)
{
    int open;

    pthread_mutex_lock(&dx_lock);
    open = dx_open_flag;
    pthread_mutex_unlock(&dx_lock);
    return open;
}

static struct dx_job *dx_job_make(enum dx_job_kind kind, const char *html, int x, int y, int width, int height)
{
    struct dx_job *job;

    job = calloc(1, sizeof(*job));
    if (job == NULL) return NULL;
    if (html != NULL) {
        job->html = strdup(html);
        if (job->html == NULL) {
            free(job);
            return NULL;
        }
    }
    job->kind = kind;
    job->x = x;
    job->y = y;
    job->width = width;
    job->height = height;
    return job;
}

static void dx_job_post_locked(struct dx_job *job)
{
    if (dx_jobs_tail == NULL)
        dx_jobs_head = job;
    else
        dx_jobs_tail->next = job;
    dx_jobs_tail = job;
}

int dx_push_job(enum dx_job_kind kind, const char *html, int x, int y, int width, int height)
{
    struct dx_job *job;
    int fd;

    if (kind != DX_JOB_CLOSE && kind != DX_JOB_PREFETCH && !dx_is_open()) {
        errno = EINVAL;
        return -1;
    }
    job = dx_job_make(kind, html, x, y, width, height);
    if (job == NULL) return -1;
    pthread_mutex_lock(&dx_lock);
    dx_job_post_locked(job);
    fd = dx_job_fd_locked();
    if (fd >= 0) dx_fd_signal(fd);
    pthread_mutex_unlock(&dx_lock);
    if (fd < 0) return -1;
    return 0;
}

void dx_drain_jobs(void)
{
    struct dx_job *job;
    struct dx_job *next;

    pthread_mutex_lock(&dx_lock);
    job = dx_jobs_head;
    dx_jobs_head = NULL;
    dx_jobs_tail = NULL;
    pthread_mutex_unlock(&dx_lock);
    while (job != NULL) {
        next = job->next;
        dx_apply_job(job);
        free(job->html);
        free(job);
        job = next;
    }
}

int dx_popup_event_fd(void)
{
    int fd;

    pthread_mutex_lock(&dx_lock);
    fd = dx_event_fd_locked();
    pthread_mutex_unlock(&dx_lock);
    return fd;
}

int dx_popup_fd(void) { return dx_popup_event_fd(); }

int dx_popup_abi(void) { return 1; }
