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
pthread_cond_t dx_sync_cond = PTHREAD_COND_INITIALIZER;
unsigned long dx_sync_queued;
unsigned long dx_sync_done;
struct dx_job *dx_jobs_head;
struct dx_job *dx_jobs_tail;
int dx_idle_posted;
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

int dx_trace(void)
{
    if (dx_trace_flag < 0) dx_trace_flag = getenv("DOMINUX_POPUP_TRACE") != NULL;
    return dx_trace_flag;
}

int dx_motion_x = -1;
int dx_motion_y = -1;
int dx_drag_active;

int dx_ensure_thread(void)
{
    pthread_t thread;
    int start = 0;
    int rc;

    pthread_mutex_lock(&dx_lock);
    if (!dx_started) {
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
    return dx_push_job_wait(DX_JOB_MOVE, NULL, x, y, width, height);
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
        pthread_mutex_unlock(&dx_lock);
        return 0;
    }
    index = dx_slot_head;
    length = strlen(dx_slots[index]);
    if (length >= (size_t)capacity) {
        dx_slot_head = (dx_slot_head + 1) % DX_POPUP_SLOTS;
        dx_slot_count -= 1;
        pthread_mutex_unlock(&dx_lock);
        errno = EMSGSIZE;
        return -1;
    }
    memcpy(buffer, dx_slots[index], length + 1);
    dx_slot_head = (dx_slot_head + 1) % DX_POPUP_SLOTS;
    dx_slot_count -= 1;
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

static int dx_job_post_locked(struct dx_job *job, int *wait)
{
    int post;

    if (dx_jobs_tail == NULL)
        dx_jobs_head = job;
    else
        dx_jobs_tail->next = job;
    dx_jobs_tail = job;
    post = !dx_idle_posted;
    dx_idle_posted = 1;
    *wait = post;
    return 0;
}

static int dx_jobs_posted(int post)
{
    if (!post) return 0;
    if (g_idle_add(dx_on_drain, NULL) != 0) return 0;
    pthread_mutex_lock(&dx_lock);
    dx_idle_posted = 0;
    pthread_mutex_unlock(&dx_lock);
    return -1;
}

int dx_push_job(enum dx_job_kind kind, const char *html, int x, int y, int width, int height)
{
    struct dx_job *job;
    int post;

    if (kind != DX_JOB_CLOSE && kind != DX_JOB_PREFETCH && !dx_is_open()) {
        errno = EINVAL;
        return -1;
    }
    job = dx_job_make(kind, html, x, y, width, height);
    if (job == NULL) return -1;
    pthread_mutex_lock(&dx_lock);
    dx_job_post_locked(job, &post);
    pthread_mutex_unlock(&dx_lock);
    return dx_jobs_posted(post);
}

int dx_push_job_wait(enum dx_job_kind kind, const char *html, int x, int y, int width, int height)
{
    struct dx_job *job;
    struct timespec deadline;
    unsigned long seq;
    int post;

    if (kind != DX_JOB_CLOSE && kind != DX_JOB_PREFETCH && !dx_is_open()) {
        errno = EINVAL;
        return -1;
    }
    job = dx_job_make(kind, html, x, y, width, height);
    if (job == NULL) return -1;
    pthread_mutex_lock(&dx_lock);
    job->sync = 1;
    seq = ++dx_sync_queued;
    job->sync_seq = seq;
    dx_job_post_locked(job, &post);
    pthread_mutex_unlock(&dx_lock);
    if (dx_jobs_posted(post) < 0) return -1;
    clock_gettime(CLOCK_REALTIME, &deadline);
    deadline.tv_sec += 5;
    pthread_mutex_lock(&dx_lock);
    while (dx_sync_done < seq) {
        if (pthread_cond_timedwait(&dx_sync_cond, &dx_lock, &deadline) != 0) break;
    }
    pthread_mutex_unlock(&dx_lock);
    return 0;
}

gboolean dx_on_drain(gpointer data)
{
    struct dx_job *job;
    struct dx_job *next;

    (void)data;
    pthread_mutex_lock(&dx_lock);
    job = dx_jobs_head;
    dx_jobs_head = NULL;
    dx_jobs_tail = NULL;
    dx_idle_posted = 0;
    pthread_mutex_unlock(&dx_lock);
    while (job != NULL) {
        next = job->next;
        dx_apply_job(job);
        if (job->sync) {
            pthread_mutex_lock(&dx_lock);
            dx_sync_done = job->sync_seq;
            pthread_cond_broadcast(&dx_sync_cond);
            pthread_mutex_unlock(&dx_lock);
        }
        free(job->html);
        free(job);
        job = next;
    }
    return G_SOURCE_REMOVE;
}

int dx_popup_abi(void) { return 1; }
