#define _GNU_SOURCE

#include "dominux_shim.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <sys/shm.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <linux/futex.h>
#include <limits.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/un.h>
#include <unistd.h>

#ifndef DX_NO_WEBKIT
#include <X11/Xutil.h>
#include <gdk/gdkx.h>
#include <gtk/gtk.h>
#include <jsc/jsc.h>
#include <pthread.h>
#include <webkit2/webkit2.h>
#endif

/* Linux SCM_MAX_FD; larger control messages are rejected by the kernel. */
#define DX_SCM_MAX_FD 253

void *dx_alloc(size_t bytes)
{
    return calloc(1, bytes == 0 ? 1 : bytes);
}

void dx_free(void *ptr)
{
    free(ptr);
}

void *dx_mmap(size_t length, int prot, int flags, int fd, long offset)
{
    void *mapped = mmap(NULL, length, prot, flags, fd, (off_t)offset);
    return mapped == MAP_FAILED ? NULL : mapped;
}

int dx_munmap(void *ptr, size_t length) { return munmap(ptr, length); }

int dx_poke_ptr(void *base, size_t offset, void *value)
{
    if (base == NULL || value == NULL) {
        errno = EINVAL;
        return -1;
    }
    memcpy((char *)base + offset, &value, sizeof(value));
    return 0;
}

void *dx_peek_ptr(const void *base, size_t offset)
{
    void *value;

    if (base == NULL) {
        errno = EINVAL;
        return NULL;
    }
    memcpy(&value, (const char *)base + offset, sizeof(value));
    return value;
}

int dx_open(const char *path, int flags, int mode)
{
    return open(path, flags, (mode_t)mode);
}

int dx_close(int fd) { return close(fd); }

long dx_read(int fd, void *buf, size_t count)
{
    ssize_t got;

    do {
        got = read(fd, buf, count);
    } while (got < 0 && errno == EINTR);
    return (long)got;
}

long dx_write(int fd, const void *buf, size_t count)
{
    ssize_t sent;

    do {
        sent = write(fd, buf, count);
    } while (sent < 0 && errno == EINTR);
    return (long)sent;
}

int dx_ioctl(int fd, unsigned long request, void *arg)
{
    return ioctl(fd, request, arg);
}

int dx_open_card(const char *path) { return open(path, O_RDWR | O_CLOEXEC); }

int dx_socket_unix(void)
{
    return socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
}

int dx_bind_unix(int fd, const char *path, int mode)
{
    struct sockaddr_un addr;
    size_t len;

    if (path == NULL || path[0] == '\0') {
        errno = EINVAL;
        return -1;
    }
    len = strlen(path);
    if (len >= sizeof(addr.sun_path)) {
        errno = ENAMETOOLONG;
        return -1;
    }
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    memcpy(addr.sun_path, path, len + 1);
    unlink(path);
    if (bind(fd, (struct sockaddr *)&addr,
             (socklen_t)(offsetof(struct sockaddr_un, sun_path) + len + 1)) < 0)
        return -1;
    return chmod(path, (mode_t)mode);
}

int dx_socket_tcp(void)
{
    int fd;
    int on = 1;

    fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    if (fd < 0)
        return -1;
    if (setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &on, sizeof(on)) < 0) {
        int saved = errno;

        close(fd);
        errno = saved;
        return -1;
    }
    return fd;
}

int dx_bind_tcp(int fd, int port)
{
    struct sockaddr_in addr;

    if (port < 0 || port > 65535) {
        errno = EINVAL;
        return -1;
    }
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_ANY);
    addr.sin_port = htons((uint16_t)port);
    return bind(fd, (struct sockaddr *)&addr, sizeof(addr));
}

int dx_set_nodelay(int fd)
{
    int on = 1;

    return setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof(on));
}

int dx_peer_addr(int fd, char *out, unsigned long len)
{
    struct sockaddr_storage addr;
    socklen_t size = sizeof(addr);

    if (out == NULL || len == 0) {
        errno = EINVAL;
        return -1;
    }
    out[0] = '\0';
    if (getpeername(fd, (struct sockaddr *)&addr, &size) < 0)
        return -1;
    if (addr.ss_family == AF_INET) {
        const struct sockaddr_in *in = (const struct sockaddr_in *)&addr;

        if (inet_ntop(AF_INET, &in->sin_addr, out, (socklen_t)len) == NULL)
            return -1;
        return 4;
    }
    if (addr.ss_family == AF_INET6) {
        const struct sockaddr_in6 *in6 = (const struct sockaddr_in6 *)&addr;

        if (inet_ntop(AF_INET6, &in6->sin6_addr, out, (socklen_t)len) == NULL)
            return -1;
        return 6;
    }
    return 0;
}

int dx_listen(int fd, int backlog)
{
    int rc;

    do {
        rc = listen(fd, backlog);
    } while (rc < 0 && errno == EINTR);
    return rc;
}

int dx_accept(int fd)
{
    int rc;

    do {
        rc = accept4(fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
    } while (rc < 0 && errno == EINTR);
    return rc;
}

int dx_connect_unix(const char *path)
{
    struct sockaddr_un addr;
    size_t len;
    int fd;
    int rc;

    if (path == NULL || path[0] == '\0') {
        errno = EINVAL;
        return -1;
    }
    len = strlen(path);
    if (len >= sizeof(addr.sun_path)) {
        errno = ENAMETOOLONG;
        return -1;
    }
    fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0)
        return -1;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    memcpy(addr.sun_path, path, len + 1);
    do {
        rc = connect(fd, (struct sockaddr *)&addr,
                     (socklen_t)(offsetof(struct sockaddr_un, sun_path) + len + 1));
    } while (rc < 0 && errno == EINTR);
    if (rc < 0) {
        int saved = errno;

        close(fd);
        errno = saved;
        return -1;
    }
    return fd;
}

int dx_set_timeout(int fd, int milliseconds)
{
    struct timeval limit;

    if (milliseconds < 0) {
        errno = EINVAL;
        return -1;
    }
    limit.tv_sec = milliseconds / 1000;
    limit.tv_usec = (milliseconds % 1000) * 1000;
    return setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof(limit));
}

int dx_set_nonblock(int fd)
{
    int flags;
    int rc;

    flags = fcntl(fd, F_GETFL);
    if (flags < 0)
        return -1;
    do {
        rc = fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    } while (rc < 0 && errno == EINTR);
    return rc;
}

long dx_recv(int fd, void *buf, size_t count)
{
    ssize_t got;

    do {
        got = recv(fd, buf, count, 0);
    } while (got < 0 && errno == EINTR);
    return (long)got;
}

long dx_send(int fd, const void *buf, size_t count)
{
    ssize_t sent;

    do {
        sent = send(fd, buf, count, MSG_NOSIGNAL);
    } while (sent < 0 && errno == EINTR);
    return (long)sent;
}

long dx_recv_fds(int fd, void *buf, size_t count, int *fds, int max_fds)
{
    struct msghdr msg;
    struct iovec iov;
    struct cmsghdr *cmsg;
    char *control = NULL;
    size_t space = 0;
    size_t received = 0;
    ssize_t got;
    int i;

    if (max_fds < 0 || (max_fds > 0 && fds == NULL)) {
        errno = EINVAL;
        return -1;
    }
    if ((size_t)max_fds > (SIZE_MAX - CMSG_SPACE(0)) / sizeof(int)) {
        errno = EINVAL;
        return -1;
    }
    for (i = 0; i < max_fds; i++)
        fds[i] = -1;

    memset(&msg, 0, sizeof(msg));
    iov.iov_base = buf;
    iov.iov_len = count;
    msg.msg_iov = &iov;
    msg.msg_iovlen = 1;

    if (max_fds > 0) {
        space = CMSG_SPACE((size_t)max_fds * sizeof(int));
        control = dx_alloc(space);
        if (control == NULL)
            return -1;
        msg.msg_control = control;
        msg.msg_controllen = space;
    }

    do {
        got = recvmsg(fd, &msg, 0);
    } while (got < 0 && errno == EINTR);

    if (got < 0) {
        dx_free(control);
        return -1;
    }
    if ((msg.msg_flags & MSG_CTRUNC) != 0) {
        dx_free(control);
        errno = EMSGSIZE;
        return -1;
    }

    for (cmsg = CMSG_FIRSTHDR(&msg); cmsg != NULL;
         cmsg = CMSG_NXTHDR(&msg, cmsg)) {
        size_t bytes;
        size_t count_fds;

        if (cmsg->cmsg_level != SOL_SOCKET || cmsg->cmsg_type != SCM_RIGHTS)
            continue;
        if (cmsg->cmsg_len < CMSG_LEN(0))
            continue;
        bytes = (size_t)cmsg->cmsg_len - CMSG_LEN(0);
        count_fds = bytes / sizeof(int);
        if (count_fds > (size_t)max_fds - received)
            count_fds = (size_t)max_fds - received;
        memcpy(fds + received, CMSG_DATA(cmsg), count_fds * sizeof(int));
        received += count_fds;
    }

    dx_free(control);
    return (long)got;
}

long dx_send_fds(int fd, const void *buf, size_t count, const int *fds,
                 int fd_count)
{
    struct msghdr msg;
    struct iovec iov;
    struct cmsghdr *cmsg;
    char *control = NULL;
    ssize_t sent;

    if (fd_count < 0 || (fd_count > 0 && fds == NULL) ||
        fd_count > DX_SCM_MAX_FD) {
        errno = EINVAL;
        return -1;
    }

    memset(&msg, 0, sizeof(msg));
    iov.iov_base = (void *)buf;
    iov.iov_len = count;
    msg.msg_iov = &iov;
    msg.msg_iovlen = 1;

    if (fd_count > 0) {
        size_t space = CMSG_SPACE((size_t)fd_count * sizeof(int));

        control = dx_alloc(space);
        if (control == NULL)
            return -1;
        msg.msg_control = control;
        msg.msg_controllen = space;
        cmsg = CMSG_FIRSTHDR(&msg);
        cmsg->cmsg_level = SOL_SOCKET;
        cmsg->cmsg_type = SCM_RIGHTS;
        cmsg->cmsg_len = CMSG_LEN((size_t)fd_count * sizeof(int));
        memcpy(CMSG_DATA(cmsg), fds, (size_t)fd_count * sizeof(int));
    }

    do {
        sent = sendmsg(fd, &msg, MSG_NOSIGNAL);
    } while (sent < 0 && errno == EINTR);

    dx_free(control);
    return (long)sent;
}

int dx_poll(void *fds, unsigned long nfds, int timeout_ms)
{
    int rc;

    if (fds == NULL && nfds != 0) {
        errno = EINVAL;
        return -1;
    }
    rc = poll((struct pollfd *)fds, (nfds_t)nfds, timeout_ms);
    if (rc < 0 && errno == EINTR)
        return -2;
    return rc;
}

void *dx_shmat(int shmid)
{
    void *addr = shmat(shmid, NULL, 0);
    if (addr == (void *)-1)
        return NULL;
    return addr;
}

void *dx_shmat_flags(int shmid, int flags)
{
    void *addr = shmat(shmid, NULL, flags);
    if (addr == (void *)-1)
        return NULL;
    return addr;
}

int dx_shmdt(void *ptr) { return shmdt(ptr); }

long dx_shm_size(int shmid)
{
    struct shmid_ds info;

    if (shmctl(shmid, IPC_STAT, &info) < 0)
        return -1;
    return (long)info.shm_segsz;
}

int dx_shm_new(long size)
{
    return shmget(IPC_PRIVATE, (size_t)size, IPC_CREAT | 0600);
}

int dx_shm_free(int shmid) { return shmctl(shmid, IPC_RMID, NULL); }

void *dx_ptr_offset(void *ptr, size_t offset)
{
    if (ptr == NULL)
        return NULL;
    return (char *)ptr + offset;
}

long dx_fd_size(int fd)
{
    struct stat info;

    if (fstat(fd, &info) < 0)
        return -1;
    return (long)info.st_size;
}

int dx_memfd_create(const char *name, long size)
{
    int fd = memfd_create(name == NULL ? "dominux-shm" : name, MFD_CLOEXEC);
    int saved;

    if (fd < 0)
        return -1;
    if (size <= 0 || ftruncate(fd, (off_t)size) == 0)
        return fd;
    saved = errno;
    close(fd);
    errno = saved;
    return -1;
}

int dx_dup(int fd) { return fcntl(fd, F_DUPFD_CLOEXEC, 0); }

/* xshmfence shared-page protocol: 0 untriggered, 1 triggered, -1 waiters. */
int dx_shmfence_trigger(void *addr)
{
    int previous;

    if (addr == NULL) {
        errno = EINVAL;
        return -1;
    }
    previous = __sync_val_compare_and_swap((int *)addr, 0, 1);
    if (previous == -1) {
        __atomic_store_n((int *)addr, 1, __ATOMIC_RELEASE);
        if (syscall(SYS_futex, addr, FUTEX_WAKE, INT_MAX, NULL, NULL, 0) < 0)
            return -1;
    }
    return 0;
}

int dx_shmfence_reset(void *addr)
{
    if (addr == NULL) {
        errno = EINVAL;
        return -1;
    }
    __sync_bool_compare_and_swap((int *)addr, 1, 0);
    return 0;
}

int dx_shmfence_query(void *addr)
{
    if (addr == NULL) {
        errno = EINVAL;
        return -1;
    }
    return __atomic_load_n((int *)addr, __ATOMIC_ACQUIRE) == 1;
}

int dx_getpid(void) { return (int)getpid(); }

int dx_errno(void) { return errno; }

const char *dx_strerror(int err) { return strerror(err); }

#ifdef DX_NO_WEBKIT

static int dx_popup_absent(void)
{
    errno = ENOTSUP;
    return -1;
}

int dx_popup_open(const char *html, int x, int y, int width, int height)
{
    (void)html;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    return dx_popup_absent();
}

int dx_popup_update(const char *html)
{
    (void)html;
    return dx_popup_absent();
}

int dx_popup_prefetch(const char *html, int width, int height)
{
    (void)html;
    (void)width;
    (void)height;
    return dx_popup_absent();
}

int dx_popup_move(int x, int y, int width, int height)
{
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    return dx_popup_absent();
}

int dx_popup_close(void) { return dx_popup_absent(); }

int dx_popup_poll(char *buffer, int capacity)
{
    (void)buffer;
    (void)capacity;
    return dx_popup_absent();
}

int dx_popup_frame(char *buffer, int capacity, char *meta)
{
    (void)buffer;
    (void)capacity;
    (void)meta;
    return dx_popup_absent();
}

int dx_popup_alive(void) { return dx_popup_absent(); }

#else

#define DX_POPUP_HANDLER "dominux"
#define DX_POPUP_SLOTS 16
#define DX_POPUP_SLOT_BYTES 8192

/* The accessibility bridge registers with an AT-SPI bus this session does not
   run; libatk-bridge then segfaults in spi_register_object_to_path() the first
   time a toplevel is shown. Nothing here is accessible anyway. */
__attribute__((constructor))
static void dx_disable_a11y_bridge(void)
{
    setenv("NO_AT_BRIDGE", "1", 0);
    setenv("GTK_A11Y", "none", 0);
    /* The popup draws its own pixels at the session scale (the kit multiplies
       every metric), so GTK must not multiply them a second time. */
    setenv("GDK_SCALE", "1", 0);
    setenv("GDK_DPI_SCALE", "1", 0);
}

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

static pthread_mutex_t dx_lock = PTHREAD_MUTEX_INITIALIZER;
static struct dx_job *dx_jobs_head;
static struct dx_job *dx_jobs_tail;
static int dx_idle_posted;
static int dx_started;
static int dx_open_flag;
static char dx_slots[DX_POPUP_SLOTS][DX_POPUP_SLOT_BYTES];
static unsigned int dx_slot_head;
static unsigned int dx_slot_count;
static GtkWidget *dx_window;
static GtkWidget *dx_area;
static GtkWidget *dx_offscreen;
static WebKitWebView *dx_view;
static cairo_surface_t *dx_surface;
static guint dx_surface_seq;
static cairo_surface_t *dx_present;
static int dx_present_width;
static int dx_present_height;
static guint dx_present_seq;
static unsigned char *dx_frame_data;
static int dx_frame_width;
static int dx_frame_height;
static int dx_frame_stride;
static int dx_frame_top;
static guint dx_frame_seq;
static int dx_frame_changed;
static unsigned char *dx_frame_last;
static int dx_frame_last_width;
static int dx_frame_last_height;
static int dx_frame_last_stride;
static guint dx_accept_seq;
static int dx_snapshot_retries;
static guint dx_document_seq;
static int dx_document_seq_known;
static guint dx_snapshot_seq;
static int dx_snapshot_busy;
static int dx_snapshot_dirty;
static int dx_window_width;
static int dx_window_height;
/* The layout size of the offscreen WebView. A hidden WebView keeps the layout
   it was last shown at, so this is what its snapshots will measure. */
static int dx_view_width;
static int dx_view_height;
static char *dx_document_html;
static int dx_document_width;
static int dx_document_height;
static int dx_trace_flag = -1;
static gint64 dx_snapshot_started;
static int dx_argb;
static int dx_pending_show;
/* Set once the client has presented the current document's pixels: only then
   may the window be mapped, or the compositor would draw it empty. */
static int dx_presented;
static int dx_load_done;
static int dx_show_ready;
static guint dx_show_timer;
static int dx_closing;
static guint dx_focus_idle;
static guint dx_focus_timer;
static GdkWindow *dx_focus_watch;
static Display *dx_wheel_display;
static GIOChannel *dx_wheel_channel;
static guint dx_wheel_source;
/* Sits under the popup and over every ordinary window, from the popup's top
   edge down, so a click anywhere outside the menu dismisses it while the bar
   strip above stays clickable. */
static Window dx_catcher;
static Window dx_prior_focus;
static int dx_prior_focus_valid;

static int dx_trace(void)
{
    if (dx_trace_flag < 0)
        dx_trace_flag = getenv("DOMINUX_POPUP_TRACE") != NULL;
    return dx_trace_flag;
}
static int dx_motion_x = -1;
static int dx_motion_y = -1;

static void dx_destroy_all(void);
static void dx_hide_window(void);
static void dx_load_html(const char *html);
static void dx_set_document(const char *html, int width, int height);
static int dx_document_is(const char *html, int width, int height);
static int dx_ensure_thread(void);
static int dx_build_window(int width, int height);
static int dx_make_offscreen(int width, int height);
static void dx_rebuild_offscreen(int width, int height);
static void dx_fit_offscreen(int width, int height);
static int dx_try_argb(GtkWidget *window);
static void dx_prefetch_window(const struct dx_job *job);
static int dx_window_visible(void);
static void dx_apply_geometry(int x, int y, int width, int height);
static void dx_place_window(int x, int y, int width, int height);
static void dx_show_window(const struct dx_job *job);
static void dx_show_now(void);
static void dx_show_timer_arm(void);
static void dx_show_timer_stop(void);
static gboolean dx_show_timeout(gpointer data);
static void dx_apply_job(const struct dx_job *job);
static gboolean dx_on_drain(gpointer data);
static void *dx_popup_main(void *data);
static int dx_is_open(void);
static gboolean dx_on_focus_out(GtkWidget *window, GdkEvent *event, gpointer data);
static GdkFilterReturn dx_focus_filter(GdkXEvent *xevent, GdkEvent *event, gpointer data);
static void dx_scroll_by(int direction);
static void dx_watch_focus(void);
static void dx_watch_wheel(Window xid);
static gboolean dx_on_wheel_io(GIOChannel *channel, GIOCondition cond, gpointer data);
static void dx_schedule_focus_check(void);
static Display *dx_xdisplay(void);
static Window dx_popup_xid(void);
static gboolean dx_on_key_press(GtkWidget *window, GdkEventKey *event, gpointer data);
static void dx_on_message(WebKitUserContentManager *manager,
                          WebKitJavascriptResult *result, gpointer data);
static void dx_push_message(const char *text);
static void dx_on_load_changed(WebKitWebView *view, WebKitLoadEvent event, gpointer data);
static void dx_request_snapshot(void);
static gboolean dx_snapshot_idle(gpointer data);
static void dx_on_snapshot(GObject *source, GAsyncResult *result, gpointer data);
static void dx_surface_store(cairo_surface_t *surface, guint seq);
static void dx_surface_clear(void);
static int dx_surface_fits_window(cairo_surface_t *surface);
static void dx_present_invalidate(void);
static gboolean dx_on_draw(GtkWidget *widget, cairo_t *cr, gpointer data);
static void dx_frame_capture(int force_full);
static void dx_frame_announce(void);
static cairo_surface_t *dx_composite_frame(void);
static gboolean dx_on_button(GtkWidget *widget, GdkEventButton *event, gpointer data);
static gboolean dx_on_motion(GtkWidget *widget, GdkEventMotion *event, gpointer data);
static gboolean dx_on_scroll(GtkWidget *widget, GdkEventScroll *event, gpointer data);
static void dx_hit(double x, double y, const char *kind);
static void dx_eval(const char *script);
static void dx_on_eval_done(GObject *source, GAsyncResult *result, gpointer data);
static void dx_grab_seat(void);
static void dx_ungrab_seat(void);
static void dx_catcher_show(void);
static void dx_catcher_hide(void);
static void dx_focus_window(void);
static void dx_request_focus(void);
static int dx_window_is_popup(Window window);
static Window dx_current_focus(void);
static Window dx_pointer_child(void);
static int dx_focus_lost(void);
static void dx_remember_focus(void);
static void dx_restore_focus(void);
static gboolean dx_focus_idle_cb(gpointer data);
static gboolean dx_focus_check_cb(gpointer data);
static gboolean dx_on_map(GtkWidget *widget, GdkEvent *event, gpointer data);
static gboolean dx_on_unmap(GtkWidget *widget, GdkEvent *event, gpointer data);
static void dx_pin_background(GtkWidget *widget);
static void dx_on_realize(GtkWidget *widget, gpointer data);
static void dx_json_escape(char *out, size_t capacity, const char *text);
static void dx_center_window(int *x, int *y, int width, int height);
static int dx_push_job(enum dx_job_kind kind, const char *html, int x, int y,
                       int width, int height);

static int dx_ensure_thread(void)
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
    if (!start)
        return 0;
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
    if (dx_ensure_thread() < 0)
        return -1;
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

int dx_popup_grab(int enable)
{
    return dx_push_job(DX_JOB_GRAB, NULL, enable != 0, 0, 0, 0);
}

int dx_popup_show(void)
{
    return dx_push_job(DX_JOB_SHOW, NULL, 0, 0, 0, 0) < 0 ? -1 : 0;
}

int dx_popup_close(void)
{
    int open;

    pthread_mutex_lock(&dx_lock);
    open = dx_open_flag;
    dx_open_flag = 0;
    dx_slot_head = 0;
    dx_slot_count = 0;
    pthread_mutex_unlock(&dx_lock);
    if (!open)
        return 0;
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

static void *dx_popup_main(void *data)
{
    GMainLoop *loop;

    (void)data;
    /* The popup speaks core input: dominux's XI2 path never surfaces wheel
       buttons to GDK, and the focus filter already reads core FocusIn/Out. */
    G_GNUC_BEGIN_IGNORE_DEPRECATIONS
    gdk_disable_multidevice();
    G_GNUC_END_IGNORE_DEPRECATIONS
    if (!gtk_init_check(NULL, NULL)) {
        pthread_mutex_lock(&dx_lock);
        dx_open_flag = 0;
        pthread_mutex_unlock(&dx_lock);
        return NULL;
    }
    {
        GtkSettings *settings = gtk_settings_get_default();
        if (settings != NULL)
            g_object_set(settings, "gtk-overlay-scrolling", FALSE, NULL);
    }
    loop = g_main_loop_new(NULL, FALSE);
    if (loop == NULL)
        return NULL;
    g_main_loop_run(loop);
    g_main_loop_unref(loop);
    dx_destroy_all();
    return NULL;
}

static int dx_is_open(void)
{
    int open;

    pthread_mutex_lock(&dx_lock);
    open = dx_open_flag;
    pthread_mutex_unlock(&dx_lock);
    return open;
}

static int dx_push_job(enum dx_job_kind kind, const char *html, int x, int y,
                       int width, int height)
{
    struct dx_job *job;
    int post;

    if (kind != DX_JOB_CLOSE && kind != DX_JOB_PREFETCH && !dx_is_open()) {
        errno = EINVAL;
        return -1;
    }
    job = calloc(1, sizeof(*job));
    if (job == NULL)
        return -1;
    if (html != NULL) {
        job->html = strdup(html);
        if (job->html == NULL) {
            free(job);
            return -1;
        }
    }
    job->kind = kind;
    job->x = x;
    job->y = y;
    job->width = width;
    job->height = height;

    pthread_mutex_lock(&dx_lock);
    if (dx_jobs_tail == NULL)
        dx_jobs_head = job;
    else
        dx_jobs_tail->next = job;
    dx_jobs_tail = job;
    post = !dx_idle_posted;
    dx_idle_posted = 1;
    pthread_mutex_unlock(&dx_lock);

    if (post && g_idle_add(dx_on_drain, NULL) == 0) {
        pthread_mutex_lock(&dx_lock);
        dx_idle_posted = 0;
        pthread_mutex_unlock(&dx_lock);
    }
    return 0;
}

static gboolean dx_on_drain(gpointer data)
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
        free(job->html);
        free(job);
        job = next;
    }
    return G_SOURCE_REMOVE;
}

static void dx_apply_job(const struct dx_job *job)
{
    switch (job->kind) {
    case DX_JOB_OPEN:
        dx_show_window(job);
        break;
    case DX_JOB_UPDATE:
        if (dx_trace())
            g_printerr("dxpopup: UPDATE %dx%d\n", dx_window_width, dx_window_height);
        dx_set_document(job->html, dx_window_width, dx_window_height);
        break;
    case DX_JOB_MOVE:
        dx_place_window(job->x, job->y, job->width, job->height);
        break;
    case DX_JOB_EVAL:
        dx_eval(job->html);
        break;
    case DX_JOB_GRAB:
        if (job->x != 0)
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
        if (dx_trace())
            g_printerr("dxpopup: SHOW-JOB mapped=%d\n", dx_window_visible());
        break;
    case DX_JOB_CLOSE:
        if (dx_trace())
            g_printerr("dxpopup: CLOSE visible=%d\n", dx_window_visible());
        dx_hide_window();
        break;
    case DX_JOB_PREFETCH:
        dx_prefetch_window(job);
        break;
    }
}

/* A depth-32 visual is what turns the popup's CSS corners into real alpha
   instead of black pixels. Without one the window stays opaque. */
static int dx_try_argb(GtkWidget *window)
{
    GdkScreen *screen = gtk_widget_get_screen(window);
    GdkDisplay *display;
    Display *xdisplay;
    GdkVisual *visual;
    XVisualInfo info;
    const char *setting = getenv("DOMINUX_POPUP_ALPHA");

    if (screen == NULL || (setting != NULL && atoi(setting) == 0))
        return 0;
    display = gdk_screen_get_display(screen);
    if (display == NULL)
        return 0;
    xdisplay = GDK_DISPLAY_XDISPLAY(display);
    if (!XMatchVisualInfo(xdisplay, gdk_x11_screen_get_screen_number(screen), 32, TrueColor, &info))
        return 0;
    visual = gdk_x11_screen_lookup_visual(screen, info.visual->visualid);
    if (visual == NULL)
        return 0;
    gtk_widget_set_visual(window, visual);
    gtk_widget_set_app_paintable(window, TRUE);
    return 1;
}

static int dx_make_offscreen(int width, int height)
{
    WebKitUserContentManager *manager;
    GtkWidget *offscreen;
    GtkWidget *view;
    GdkRGBA clear = { 0.0, 0.0, 0.0, 0.0 };

    manager = webkit_user_content_manager_new();
    g_signal_connect(manager, "script-message-received::" DX_POPUP_HANDLER,
                     G_CALLBACK(dx_on_message), NULL);
    webkit_user_content_manager_register_script_message_handler(manager, DX_POPUP_HANDLER);
    view = GTK_WIDGET(webkit_web_view_new_with_user_content_manager(manager));
    g_object_unref(manager);
    if (view == NULL)
        return -1;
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

static int dx_offscreen_fits(int width, int height)
{
    return dx_offscreen != NULL && dx_view_width == width && dx_view_height == height;
}

/* A hidden WebView never reflows to a new size request: it keeps the layout it
   was last shown at and keeps handing back snapshots of that layout. Warming a
   popup at a size the current view was not built for therefore has to rebuild
   the view, or every snapshot is the old size and no frame can fit the window. */
static void dx_fit_offscreen(int width, int height)
{
    if (dx_offscreen == NULL) {
        dx_make_offscreen(width, height);
        return;
    }
    if (dx_offscreen_fits(width, height))
        return;
    dx_rebuild_offscreen(width, height);
}

static void dx_rebuild_offscreen(int width, int height)
{
    if (dx_offscreen != NULL)
        gtk_widget_destroy(dx_offscreen);
    dx_offscreen = NULL;
    dx_view = NULL;
    dx_surface_clear();
    if (dx_make_offscreen(width, height) < 0 && dx_trace())
        g_printerr("dxpopup: offscreen rebuild failed\n");
}

static int dx_build_window(int width, int height)
{
    GtkWidget *window;
    GtkWidget *area;
    GtkCssProvider *css;

    if (dx_make_offscreen(width, height) < 0)
        return -1;

    area = gtk_drawing_area_new();
    gtk_widget_set_size_request(area, width, height);
    G_GNUC_BEGIN_IGNORE_DEPRECATIONS
    gtk_widget_set_double_buffered(area, FALSE);
    G_GNUC_END_IGNORE_DEPRECATIONS
    gtk_widget_set_can_focus(area, TRUE);
    gtk_widget_add_events(area, GDK_BUTTON_PRESS_MASK | GDK_POINTER_MOTION_MASK | GDK_SCROLL_MASK);
    g_signal_connect(area, "draw", G_CALLBACK(dx_on_draw), NULL);
    g_signal_connect_after(area, "realize", G_CALLBACK(dx_on_realize), NULL);
    g_signal_connect(area, "button-press-event", G_CALLBACK(dx_on_button), NULL);
    g_signal_connect(area, "motion-notify-event", G_CALLBACK(dx_on_motion), NULL);
    g_signal_connect(area, "scroll-event", G_CALLBACK(dx_on_scroll), NULL);

    window = gtk_window_new(GTK_WINDOW_POPUP);
    /* GTK double-buffers through a client-side pixmap and flushes it with a
       window-sized CopyArea. Since the presented pixels are not drawn through
       GTK, that flush copied an empty pixmap over the menu on the first expose. */
    G_GNUC_BEGIN_IGNORE_DEPRECATIONS
    gtk_widget_set_double_buffered(window, FALSE);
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
    g_signal_connect(window, "key-press-event", G_CALLBACK(dx_on_key_press), NULL);
    gtk_window_set_focus(GTK_WINDOW(window), area);

    css = gtk_css_provider_new();
    gtk_css_provider_load_from_data(css, "window{background-color:transparent}", -1, NULL);
    gtk_style_context_add_provider_for_screen(gtk_widget_get_screen(window),
                                             GTK_STYLE_PROVIDER(css),
                                             GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
    g_object_unref(css);

    dx_area = area;
    dx_window = window;
    dx_window_width = width;
    dx_window_height = height;
    dx_motion_x = -1;
    dx_motion_y = -1;
    return 0;
}

static int dx_window_visible(void)
{
    return dx_window != NULL && gtk_widget_get_mapped(dx_window);
}

static void dx_show_timer_arm(void)
{
    if (dx_show_timer == 0)
        dx_show_timer = g_timeout_add(250, dx_show_timeout, NULL);
}

static void dx_show_timer_stop(void)
{
    if (dx_show_timer != 0) {
        g_source_remove(dx_show_timer);
        dx_show_timer = 0;
    }
}

static void dx_show_window(const struct dx_job *job)
{
    int fresh;
    int width = job->width;
    int height = job->height;

    /* A close job for the previous menu may still be ahead of this one in the
       queue; the flag must be set when the open is applied, not when queued. */
    pthread_mutex_lock(&dx_lock);
    dx_open_flag = 1;
    pthread_mutex_unlock(&dx_lock);
    if (dx_window == NULL && dx_build_window(job->width, job->height) < 0)
        return;
    fresh = !dx_document_is(job->html, job->width, job->height);
    /* A resident view settled at its reported size, which may differ from the
       model estimate; re-show it exactly as it was drawn. */
    if (!fresh && dx_window_width > 0 && dx_window_height > 0) {
        width = dx_window_width;
        height = dx_window_height;
    }
    dx_apply_geometry(job->x, job->y, width, height);
    /* Realised, not mapped: the client needs the popup's XID before a frame can
       be announced, and the window must stay uncomposited until that Present
       lands. Realising here lets the first snapshot be announced at once
       instead of after the 250 ms show fallback. */
    if (!gtk_widget_get_realized(dx_window))
        gtk_widget_realize(dx_window);
    if (!fresh && dx_surface != NULL && dx_surface_fits_window(dx_surface)) {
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
        if (!dx_snapshot_busy)
            dx_request_snapshot();
        if (dx_trace())
            g_printerr("dxpopup: OPEN prefetched %dx%d waiting for snapshot\n", width, height);
        return;
    }
    if (!dx_window_visible())
        dx_surface_clear();
    if (dx_trace())
        g_printerr("dxpopup: OPEN fresh %dx%d pending=%d\n", width, height, dx_pending_show);
    dx_set_document(job->html, job->width, job->height);
}

static void dx_show_now(void)
{
    if (dx_window == NULL || dx_surface == NULL)
        return;
    dx_pending_show = 0;
    dx_show_ready = 0;
    dx_show_timer_stop();
    /* Realised, not mapped: the client needs the XID to present into, and the
       window must not be composited before that Present lands. */
    if (!gtk_widget_get_realized(dx_window))
        gtk_widget_realize(dx_window);
    if (!dx_surface_fits_window(dx_surface)) {
        /* The accepted snapshot belongs to another layout. Presenting it would
           put a scaled or truncated frame on screen, so wait for one this
           window can show instead. */
        dx_pending_show = 1;
        dx_show_ready = 0;
        dx_accept_seq = 0;
        dx_show_timer_arm();
        if (!dx_snapshot_busy)
            dx_request_snapshot();
        return;
    }
    /* A remapped window has no retained pixels below or above a partial band.
       A prefetch already captured this surface; copying it again would put a
       full-frame memcpy back on the click path. */
    if (!dx_frame_changed || dx_frame_seq != dx_surface_seq ||
        dx_frame_width != dx_window_width || dx_frame_height != dx_window_height)
        dx_frame_capture(1);
    dx_frame_announce();
    if (dx_presented && !dx_window_visible()) {
        gtk_widget_show_all(dx_window);
        dx_request_focus();
    }
    if (dx_trace())
        g_printerr("dxpopup: SHOW mapped=%d presented=%d %dx%d seq=%u\n",
                   dx_window_visible(), dx_presented, dx_window_width,
                   dx_window_height, dx_surface_seq);
}

static gboolean dx_show_timeout(gpointer data)
{
    (void)data;
    dx_show_timer = 0;
    if (dx_pending_show == 0)
        return G_SOURCE_REMOVE;
    if (dx_trace())
        g_printerr("dxpopup: SHOW-FALLBACK surface=%d pending=%d ready=%d\n",
                   dx_surface != NULL, dx_pending_show, dx_show_ready);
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
    } else {
        dx_show_now();
    }
    return G_SOURCE_REMOVE;
}

static void dx_prefetch_window(const struct dx_job *job)
{
    /* The open flag is raised when the open job is queued, before the prefetch
       that precedes it is applied; only a mapped window must not be reloaded. */
    if (dx_window_visible())
        return;
    if (dx_window == NULL && dx_build_window(job->width, job->height) < 0)
        return;
    dx_apply_geometry(0, 0, job->width, job->height);
    if (!dx_document_is(job->html, job->width, job->height)) {
        dx_set_document(job->html, job->width, job->height);
    } else if (!dx_offscreen_fits(job->width, job->height)) {
        /* Same document, new window size: the rebuilt view starts empty, so the
           document has to be loaded again to produce a snapshot of that size. */
        dx_fit_offscreen(job->width, job->height);
        dx_load_html(dx_document_html);
    }
    gtk_widget_hide(dx_window);
}

/* The document embeds its sequence number (`window.__dominux_seq=N`), which
   changes on every render of the same menu. Identity ignores the value so a
   resident view can be re-used; the number itself gates size messages. */
#define DX_SEQ_KEY "window.__dominux_seq="

static const char *dx_after_seq(const char *html)
{
    const char *at = strstr(html, DX_SEQ_KEY);

    if (at == NULL)
        return NULL;
    at += strlen(DX_SEQ_KEY);
    while (g_ascii_isdigit(*at))
        at++;
    return at;
}

static int dx_document_is(const char *html, int width, int height)
{
    const char *tail;
    const char *mine;

    if (html == NULL || dx_document_html == NULL ||
        width != dx_document_width || height != dx_document_height)
        return 0;
    if (strcmp(dx_document_html, html) == 0)
        return 1;
    mine = dx_after_seq(dx_document_html);
    tail = dx_after_seq(html);
    if (mine == NULL || tail == NULL)
        return 0;
    return (size_t)(mine - dx_document_html) == (size_t)(tail - html) &&
           strncmp(dx_document_html, html, (size_t)(tail - html)) == 0 &&
           strcmp(mine, tail) == 0;
}

static guint dx_document_seq_of(const char *html)
{
    const char *at = strstr(html, DX_SEQ_KEY);

    if (at == NULL)
        return 0;
    return (guint)strtoul(at + strlen(DX_SEQ_KEY), NULL, 10);
}

static void dx_set_document(const char *html, int width, int height)
{
    char *copy;

    if (html == NULL)
        return;
    dx_fit_offscreen(width, height);
    copy = strdup(html);
    if (copy != NULL) {
        free(dx_document_html);
        dx_document_html = copy;
        dx_document_width = width;
        dx_document_height = height;
        dx_document_seq = dx_document_seq_of(html);
        dx_document_seq_known = strstr(html, DX_SEQ_KEY) != NULL;
    }
    if (dx_is_open()) {
        dx_pending_show = 1;
        dx_show_ready = 0;
        dx_snapshot_retries = 0;
        /* Sequence numbers are global, so a snapshot from the previous document
           is already rejected by seq != dx_snapshot_seq. Anything from this
           document must be accepted; a larger lower bound would drop it. */
        dx_accept_seq = 0;
        dx_show_timer_arm();
        if (dx_trace())
            g_printerr("dxpopup: LOAD seq=%u %dx%d pending=1\n",
                       dx_document_seq, width, height);
    } else {
        dx_accept_seq = 0;
    }
    dx_load_html(html);
    dx_request_focus();
}

static void dx_load_html(const char *html)
{
    if (dx_view == NULL || html == NULL)
        return;
    dx_load_done = 0;
    webkit_web_view_load_html(dx_view, html, NULL);
    dx_request_snapshot();
}

static void dx_apply_geometry(int x, int y, int width, int height)
{
    if (dx_window == NULL || dx_area == NULL || dx_offscreen == NULL)
        return;
    if (width <= 0)
        width = 1;
    if (height <= 0)
        height = 1;
    if (x < 0 || y < 0)
        dx_center_window(&x, &y, width, height);
    gtk_window_resize(GTK_WINDOW(dx_window), width, height);
    gtk_widget_set_size_request(dx_area, width, height);
    gtk_window_resize(GTK_WINDOW(dx_offscreen), width, height);
    gtk_widget_set_size_request(GTK_WIDGET(dx_view), width, height);
    gtk_widget_queue_resize(GTK_WIDGET(dx_view));
    gtk_window_move(GTK_WINDOW(dx_window), x, y);
    if (width != dx_window_width || height != dx_window_height) {
        dx_window_width = width;
        dx_window_height = height;
        dx_present_invalidate();
    }
}

static void dx_place_window(int x, int y, int width, int height)
{
    int changed = width != dx_window_width || height != dx_window_height;

    dx_apply_geometry(x, y, width, height);
    if (changed && dx_document_html != NULL) {
        /* The hidden WebView does not reflow to a new request; rebuild it at the
           final size and reload the same document so the snapshot can fit. */
        dx_rebuild_offscreen(width, height);
        dx_document_width = width;
        dx_document_height = height;
        dx_load_html(dx_document_html);
    }
    if (dx_pending_show == 2) {
        dx_show_ready = 1;
        dx_snapshot_retries = 0;
    }
    if (changed || dx_pending_show != 0) {
        /* Only a snapshot asked for after this resize may be painted; anything
           already in flight belongs to the old layout. */
        dx_accept_seq = dx_snapshot_seq + 1;
        if (dx_trace())
            g_printerr("dxpopup: MOVE %dx%d changed=%d ready=%d accept>=%u\n",
                       width, height, changed, dx_show_ready, dx_accept_seq);
        g_idle_add(dx_snapshot_idle, NULL);
    } else if (dx_trace()) {
        g_printerr("dxpopup: MOVE %dx%d (layout unchanged)\n", width, height);
    }
}

static void dx_hide_window(void)
{
    dx_closing = 1;
    dx_pending_show = 0;
    dx_show_ready = 0;
    dx_presented = 0;
    if (dx_focus_timer != 0) {
        g_source_remove(dx_focus_timer);
        dx_focus_timer = 0;
    }
    if (dx_show_timer != 0) {
        g_source_remove(dx_show_timer);
        dx_show_timer = 0;
    }
    dx_ungrab_seat();
    if (dx_window != NULL)
        gtk_widget_hide(dx_window);
    dx_restore_focus();
    dx_closing = 0;
    pthread_mutex_lock(&dx_lock);
    dx_open_flag = 0;
    pthread_mutex_unlock(&dx_lock);
}

static void dx_destroy_all(void)
{
    /* Detach every pointer first: destroying a widget runs pending draw/idle
       callbacks, and they must not see a freed surface or a half-destroyed
       area. */
    cairo_surface_t *surface = dx_surface;
    cairo_surface_t *present = dx_present;
    GtkWidget *window = dx_window;
    GtkWidget *offscreen = dx_offscreen;

    dx_ungrab_seat();
    dx_catcher_hide();
    if (dx_focus_watch != NULL) {
        gdk_window_remove_filter(dx_focus_watch, dx_focus_filter, NULL);
        dx_focus_watch = NULL;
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
    if (window != NULL)
        gtk_widget_destroy(window);
    if (offscreen != NULL)
        gtk_widget_destroy(offscreen);
    if (present != NULL)
        cairo_surface_destroy(present);
    if (surface != NULL)
        cairo_surface_destroy(surface);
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
    dx_view_width = 0;
    dx_view_height = 0;
    dx_snapshot_seq += 1;
    dx_show_timer_stop();
    pthread_mutex_lock(&dx_lock);
    dx_open_flag = 0;
    pthread_mutex_unlock(&dx_lock);
}

static gboolean dx_on_focus_out(GtkWidget *window, GdkEvent *event, gpointer data)
{
    (void)window;
    (void)event;
    (void)data;
    if (dx_trace())
        g_printerr("dxpopup: focus-out-event visible=%d closing=%d\n",
                   dx_window != NULL && gtk_widget_get_visible(dx_window), dx_closing);
    if (dx_window == NULL || dx_closing || !gtk_widget_get_visible(dx_window))
        return FALSE;
    dx_schedule_focus_check();
    return FALSE;
}

/* GDK's XI2 translator treats core FocusIn/FocusOut as synthetic only, and
   dominux emits them as core events. The filter reads them before GDK drops
   them, so the popup sees the focus it actually owns. */
static GdkFilterReturn dx_focus_filter(GdkXEvent *xevent, GdkEvent *event, gpointer data)
{
    XEvent *x = (XEvent *)xevent;

    (void)event;
    (void)data;
    if ((x->type == ButtonPress || x->type == ButtonRelease) &&
        (x->xbutton.button == 4 || x->xbutton.button == 5) &&
        dx_window_is_popup(x->xany.window)) {
        if (x->type == ButtonPress)
            dx_scroll_by(x->xbutton.button == 4 ? -1 : 1);
        return GDK_FILTER_REMOVE;
    }
    if (x->type != FocusIn && x->type != FocusOut)
        return GDK_FILTER_CONTINUE;
    if (x->xfocus.window != dx_popup_xid())
        return GDK_FILTER_CONTINUE;
    if (dx_trace())
        g_printerr("dxpopup: core %s detail=%d mode=%d\n",
                   x->type == FocusIn ? "FocusIn" : "FocusOut",
                   x->xfocus.detail, x->xfocus.mode);
    if (x->type == FocusOut && !dx_closing && dx_window != NULL &&
        gtk_widget_get_visible(dx_window))
        dx_schedule_focus_check();
    return GDK_FILTER_CONTINUE;
}

static void dx_watch_focus(void)
{
    GdkWindow *window;
    Display *display;
    Window xid;
    XWindowAttributes attributes;

    if (dx_window == NULL)
        return;
    window = gtk_widget_get_window(dx_window);
    if (window == NULL || window == dx_focus_watch)
        return;
    display = dx_xdisplay();
    xid = dx_popup_xid();
    if (display != NULL && xid != None &&
        XGetWindowAttributes(display, xid, &attributes) != 0)
        XSelectInput(display, xid, attributes.your_event_mask | FocusChangeMask | ButtonPressMask | ButtonReleaseMask);
    dx_focus_watch = window;
    gdk_window_add_filter(window, dx_focus_filter, NULL);
    dx_watch_wheel(xid);
    if (dx_trace())
        g_printerr("dxpopup: focus watch xid=0x%lx\n", (unsigned long)xid);
}

/* GDK keeps buttons on XI2 here and never re-emits wheel buttons, so a
   second connection selects the core ButtonPress it does receive. */
static void dx_watch_wheel(Window xid)
{
    int button;

    if (dx_wheel_display != NULL || xid == None)
        return;
    dx_wheel_display = XOpenDisplay(NULL);
    if (dx_wheel_display == NULL) {
        if (dx_trace())
            g_printerr("dxpopup: wheel watch failed (no display)\n");
        return;
    }
    /* The popup owns its input directly: GTK gets buttons over XI2 but does not
       surface them to the widget, so all five are grabbed here. */
    for (button = 1; button <= 5; button++)
        XGrabButton(dx_wheel_display, (unsigned)button, AnyModifier, xid, False,
                    ButtonPressMask | ButtonReleaseMask, GrabModeAsync, GrabModeAsync, None, None);
    XFlush(dx_wheel_display);
    dx_wheel_channel = g_io_channel_unix_new(ConnectionNumber(dx_wheel_display));
    dx_wheel_source = g_io_add_watch(dx_wheel_channel, G_IO_IN | G_IO_HUP, dx_on_wheel_io, NULL);
    if (dx_trace())
        g_printerr("dxpopup: wheel watch xid=0x%lx fd=%d\n", (unsigned long)xid,
                   ConnectionNumber(dx_wheel_display));
}

static void dx_catcher_ensure(void)
{
    XSetWindowAttributes attributes;

    if (dx_catcher != None || dx_wheel_display == NULL)
        return;
    attributes.override_redirect = True;
    attributes.event_mask = ButtonPressMask | ButtonReleaseMask;
    dx_catcher = XCreateWindow(dx_wheel_display, DefaultRootWindow(dx_wheel_display),
                               0, 0, 1, 1, 0, 0, InputOnly, CopyFromParent,
                               CWOverrideRedirect | CWEventMask, &attributes);
}

/* The popup is an override-redirect window that is kept above ordinary
   windows; the catcher is mapped one stacking position below it so a press on
   the menu reaches the menu and a press anywhere else reaches the catcher. It
   starts at the popup's top edge, leaving the bar strip above it clickable. */
static void dx_catcher_show(void)
{
    Display *display = dx_wheel_display;
    Window popup = dx_popup_xid();
    XWindowAttributes attributes;
    int screen;

    dx_catcher_ensure();
    if (dx_catcher == None || popup == None)
        return;
    if (!XGetWindowAttributes(display, popup, &attributes))
        return;
    screen = DefaultScreen(display);
    XMoveResizeWindow(display, dx_catcher, 0, attributes.y,
                      DisplayWidth(display, screen),
                      DisplayHeight(display, screen) - attributes.y);
    /* Raise the catcher over the tiled windows, then put the popup back on top
       of it. Stacking it directly below the popup is not enough: the window
       manager keeps the popup above the frames, so its sibling would stay
       below them and never see a click. */
    XMapRaised(display, dx_catcher);
    XRaiseWindow(display, popup);
    XFlush(display);
}

static void dx_catcher_hide(void)
{
    if (dx_catcher == None || dx_wheel_display == NULL)
        return;
    XUnmapWindow(dx_wheel_display, dx_catcher);
    XFlush(dx_wheel_display);
}

static gboolean dx_on_wheel_io(GIOChannel *channel, GIOCondition cond, gpointer data)
{
    (void)channel;
    (void)data;
    while (dx_wheel_display != NULL && XPending(dx_wheel_display) > 0) {
        XEvent event;
        XNextEvent(dx_wheel_display, &event);
        if (event.type != ButtonPress)
            continue;
        if (event.xbutton.window == dx_catcher) {
            dx_hit(-1, -1, "click");
            dx_push_message("{\"type\":\"dismiss\"}");
            continue;
        }
        if (event.xbutton.button == 4 || event.xbutton.button == 5) {
            if (dx_trace())
                g_printerr("dxpopup: wheel %u\n", (unsigned)event.xbutton.button);
            dx_scroll_by(event.xbutton.button == 4 ? -1 : 1);
        } else if (event.xbutton.button == 1) {
            if (dx_trace())
                g_printerr("dxpopup: click %d,%d\n", (int)event.xbutton.x, (int)event.xbutton.y);
            dx_hit(event.xbutton.x, event.xbutton.y, "click");
        }
    }
    return (cond & (G_IO_HUP | G_IO_ERR)) == 0 ? TRUE : FALSE;
}

static gboolean dx_on_map(GtkWidget *window, GdkEvent *event, gpointer data)
{
    (void)event;
    (void)data;
    dx_pin_background(window);
    dx_pin_background(dx_area);
    if (dx_trace())
        g_printerr("dxpopup: MAP xid=%lu\n", (unsigned long)dx_popup_xid());
    dx_watch_focus();
    dx_request_focus();
    dx_grab_seat();
    dx_catcher_show();
    return FALSE;
}

static gboolean dx_on_unmap(GtkWidget *window, GdkEvent *event, gpointer data)
{
    (void)window;
    (void)event;
    (void)data;
    if (dx_trace())
        g_printerr("dxpopup: UNMAP xid=%lu\n", (unsigned long)dx_popup_xid());
    dx_catcher_hide();
    return FALSE;
}

static gboolean dx_on_key_press(GtkWidget *window, GdkEventKey *event, gpointer data)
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
    snprintf(message, sizeof(message),
             "{\"type\":\"key\",\"keyval\":%u,\"state\":%u,\"text\":\"%s\"}",
             (unsigned)event->keyval, (unsigned)event->state, escaped);
    dx_push_message(message);
    return TRUE;
}

static void dx_json_escape(char *out, size_t capacity, const char *text)
{
    size_t at = 0;
    const unsigned char *cursor;

    for (cursor = (const unsigned char *)text; *cursor != '\0' && at + 8 < capacity; cursor++) {
        if (*cursor == '"' || *cursor == '\\') {
            out[at++] = '\\';
            out[at++] = (char)*cursor;
        } else if (*cursor < 0x20) {
            at += (size_t)snprintf(out + at, capacity - at, "\\u%04x", *cursor);
        } else {
            out[at++] = (char)*cursor;
        }
    }
    out[at] = '\0';
}

static void dx_center_window(int *x, int *y, int width, int height)
{
    GdkDisplay *display = gdk_display_get_default();
    GdkMonitor *monitor;
    GdkRectangle geometry;

    *x = 0;
    *y = 0;
    if (display == NULL)
        return;
    monitor = gdk_display_get_monitor(display, 0);
    if (monitor == NULL)
        return;
    gdk_monitor_get_geometry(monitor, &geometry);
    *x = geometry.x + (geometry.width - width) / 2;
    *y = geometry.y + (geometry.height - height) / 3;
}

static void dx_eval(const char *script)
{
    if (dx_view == NULL || script == NULL)
        return;
    webkit_web_view_evaluate_javascript(dx_view, script, -1, NULL, NULL, NULL,
                                        dx_on_eval_done, NULL);
}

static void dx_on_eval_done(GObject *source, GAsyncResult *result, gpointer data)
{
    GError *error = NULL;
    JSCValue *value;

    (void)data;
    value = webkit_web_view_evaluate_javascript_finish(WEBKIT_WEB_VIEW(source), result, &error);
    if (error != NULL)
        g_error_free(error);
    if (value != NULL)
        g_object_unref(value);
    if (dx_view != NULL && source == G_OBJECT(dx_view))
        dx_request_snapshot();
}

static void dx_grab_seat(void)
{
    /* Focus, not a seat grab. A pointer or keyboard grab would swallow the
       bar's clicks and every global shortcut, so a menu could not be switched
       or the launcher opened while it is up. Outside clicks are caught by the
       dedicated window below instead. */
    dx_request_focus();
}

static void dx_ungrab_seat(void)
{
    GdkDisplay *display = gdk_display_get_default();
    GdkSeat *seat;

    if (display == NULL)
        return;
    seat = gdk_display_get_default_seat(display);
    if (seat != NULL)
        gdk_seat_ungrab(seat);
}

static Display *dx_xdisplay(void)
{
    GdkDisplay *display = gdk_display_get_default();

    return display == NULL ? NULL : GDK_DISPLAY_XDISPLAY(display);
}

static Window dx_popup_xid(void)
{
    GdkWindow *window;

    if (dx_window == NULL)
        return None;
    window = gtk_widget_get_window(dx_window);
    return window == NULL ? None : gdk_x11_window_get_xid(window);
}

static Window dx_current_focus(void)
{
    Display *display = dx_xdisplay();
    Window focus = None;
    int revert = 0;

    if (display == NULL)
        return None;
    XGetInputFocus(display, &focus, &revert);
    return focus;
}

static Window dx_pointer_child(void)
{
    Display *display = dx_xdisplay();
    Window root, root_return, child_return = None;
    int root_x, root_y, window_x, window_y;
    unsigned int mask = 0;

    if (display == NULL)
        return None;
    root = DefaultRootWindow(display);
    if (!XQueryPointer(display, root, &root_return, &child_return, &root_x, &root_y,
                       &window_x, &window_y, &mask))
        return None;
    return child_return;
}

/* X reports only the window that lost focus, so the new owner is read back
   from the server. Focus left the popup only when that owner is a foreign
   window: an ancestor walk covers GTK's own child windows. */
static int dx_window_is_popup(Window window)
{
    Display *display = dx_xdisplay();
    Window xid = dx_popup_xid();
    int depth = 0;

    if (display == NULL || xid == None)
        return 0;
    while (window != None && window != xid && depth < 64) {
        Window root = None, parent = None, *children = NULL;
        unsigned int count = 0;

        if (!XQueryTree(display, window, &root, &parent, &children, &count))
            return 0;
        if (children != NULL)
            XFree(children);
        window = parent;
        depth += 1;
    }
    return window == xid;
}

static int dx_focus_lost(void)
{
    Window focus = dx_current_focus();

    if (focus == PointerRoot)
        focus = dx_pointer_child();
    if (focus == None)
        return 0;
    return !dx_window_is_popup(focus);
}

static void dx_remember_focus(void)
{
    Window focus;

    if (dx_prior_focus_valid)
        return;
    focus = dx_current_focus();
    if (focus == None || focus == PointerRoot || dx_window_is_popup(focus))
        return;
    dx_prior_focus = focus;
    dx_prior_focus_valid = 1;
}

static void dx_focus_window(void)
{
    Display *display = dx_xdisplay();
    Window xid = dx_popup_xid();

    if (display == NULL || xid == None || dx_closing)
        return;
    if (dx_window == NULL || !gtk_widget_get_visible(dx_window))
        return;
    dx_remember_focus();
    if (dx_area != NULL)
        gtk_window_set_focus(GTK_WINDOW(dx_window), dx_area);
    XSetInputFocus(display, xid, RevertToParent, CurrentTime);
    XFlush(display);
    if (dx_trace())
        g_printerr("dxpopup: focus in xid=0x%lx\n", (unsigned long)xid);
}

static gboolean dx_focus_idle_cb(gpointer data)
{
    (void)data;
    dx_focus_idle = 0;
    dx_focus_window();
    return G_SOURCE_REMOVE;
}

static void dx_request_focus(void)
{
    if (dx_focus_idle != 0)
        return;
    dx_focus_idle = g_idle_add(dx_focus_idle_cb, NULL);
}

static void dx_schedule_focus_check(void)
{
    if (dx_focus_timer == 0)
        dx_focus_timer = g_timeout_add(60, dx_focus_check_cb, NULL);
}

static gboolean dx_focus_check_cb(gpointer data)
{
    (void)data;
    dx_focus_timer = 0;
    if (dx_window == NULL || dx_closing || !gtk_widget_get_visible(dx_window))
        return G_SOURCE_REMOVE;
    if (!dx_focus_lost()) {
        if (dx_trace())
            g_printerr("dxpopup: focus out ignored, still inside\n");
        return G_SOURCE_REMOVE;
    }
    if (dx_trace())
        g_printerr("dxpopup: focus out to 0x%lx, closing\n", (unsigned long)dx_current_focus());
    dx_hide_window();
    return G_SOURCE_REMOVE;
}

static void dx_restore_focus(void)
{
    Display *display = dx_xdisplay();
    Window focus;
    XWindowAttributes attributes;

    if (!dx_prior_focus_valid)
        return;
    dx_prior_focus_valid = 0;
    if (display == NULL || dx_prior_focus == None)
        return;
    focus = dx_current_focus();
    if (focus != None && focus != PointerRoot && !dx_window_is_popup(focus))
        return;
    if (!XGetWindowAttributes(display, dx_prior_focus, &attributes))
        return;
    XSetInputFocus(display, dx_prior_focus, RevertToPointerRoot, CurrentTime);
    XFlush(display);
    if (dx_trace())
        g_printerr("dxpopup: focus restored to 0x%lx\n", (unsigned long)dx_prior_focus);
}

static void dx_on_load_changed(WebKitWebView *view, WebKitLoadEvent event, gpointer data)
{
    (void)view;
    (void)data;
    if (event == WEBKIT_LOAD_FINISHED) {
        dx_load_done = 1;
        dx_request_snapshot();
        dx_request_focus();
    }
}

static gboolean dx_snapshot_idle(gpointer data)
{
    (void)data;
    dx_request_snapshot();
    return G_SOURCE_REMOVE;
}

static void dx_request_snapshot(void)
{
    guint seq;

    if (dx_view == NULL)
        return;
    if (dx_snapshot_busy) {
        dx_snapshot_dirty = 1;
        return;
    }
    dx_snapshot_busy = 1;
    dx_snapshot_dirty = 0;
    dx_snapshot_started = g_get_monotonic_time();
    seq = dx_snapshot_seq + 1;
    if (seq == 0)
        seq = 1;
    dx_snapshot_seq = seq;
    webkit_web_view_get_snapshot(dx_view, WEBKIT_SNAPSHOT_REGION_VISIBLE,
                                 WEBKIT_SNAPSHOT_OPTIONS_NONE, NULL,
                                 dx_on_snapshot, GUINT_TO_POINTER(seq));
}

static int dx_surface_image(cairo_surface_t *surface)
{
    return surface != NULL && cairo_surface_get_type(surface) == CAIRO_SURFACE_TYPE_IMAGE;
}

static int dx_surface_width(cairo_surface_t *surface)
{
    return dx_surface_image(surface) ? cairo_image_surface_get_width(surface) : 0;
}

static int dx_surface_height(cairo_surface_t *surface)
{
    return dx_surface_image(surface) ? cairo_image_surface_get_height(surface) : 0;
}

static void dx_surface_clear(void)
{
    if (dx_surface != NULL)
        cairo_surface_destroy(dx_surface);
    dx_surface = NULL;
    dx_surface_seq = 0;
    dx_present_invalidate();
}

static void dx_surface_store(cairo_surface_t *surface, guint seq)
{
    if (dx_surface != NULL)
        cairo_surface_destroy(dx_surface);
    dx_surface = surface;
    dx_surface_seq = seq;
    dx_present_invalidate();
    /* Every announced frame must carry the whole window: the client uploads it
       into a two-slot ring, and a changed-row band alone leaves the other slot's
       untouched rows undefined, which composited as wallpaper on the first
       open. Full frames cost a few MiB per menu event and keep every slot valid. */
    dx_frame_capture(1);
}

static int dx_surface_fits_window(cairo_surface_t *surface)
{
    return dx_surface_width(surface) == dx_window_width &&
           dx_surface_height(surface) == dx_window_height;
}

/* WebKit hands over a snapshot of a page it has not painted yet: an ARGB
   surface whose every pixel is transparent. Presenting it blanks the menu for
   as long as the next snapshot takes, so it is dropped and asked for again. */
static int dx_surface_blank(cairo_surface_t *surface)
{
    const unsigned char *data;
    int width;
    int height;
    int stride;
    int x;
    int y;

    if (surface == NULL || !dx_surface_image(surface))
        return 0;
    cairo_surface_flush(surface);
    data = cairo_image_surface_get_data(surface);
    if (data == NULL)
        return 0;
    width = cairo_image_surface_get_width(surface);
    height = cairo_image_surface_get_height(surface);
    stride = cairo_image_surface_get_stride(surface);
    if (width <= 0 || height <= 0 || stride <= 0)
        return 1;
    for (y = 0; y < 64; y++) {
        int py = (y * (height - 1)) / 63;
        for (x = 0; x < 64; x++) {
            int px = (x * (width - 1)) / 63;
            if (data[(size_t)py * (size_t)stride + (size_t)px * 4 + 3] > 8)
                return 0;
        }
    }
    return 1;
}

static void dx_on_snapshot(GObject *source, GAsyncResult *result, gpointer data)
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
    if (error != NULL)
        g_error_free(error);
    if (surface == NULL)
        return;
    if (seq != dx_snapshot_seq || source != G_OBJECT(dx_view) || seq < dx_accept_seq) {
        if (dx_trace())
            g_printerr("dxpopup: SNAPSHOT seq=%u %dx%d dropped (accept>=%u current=%u)\n",
                       seq, dx_surface_width(surface), dx_surface_height(surface),
                       dx_accept_seq, dx_snapshot_seq);
        cairo_surface_destroy(surface);
    } else {
        fits = dx_surface_fits_window(surface);
        if (dx_pending_show != 0 && dx_show_ready && !dx_load_done) {
            if (dx_trace())
                g_printerr("dxpopup: SNAPSHOT seq=%u before load, dropped\n", seq);
            cairo_surface_destroy(surface);
            dx_accept_seq = dx_snapshot_seq + 1;
            g_idle_add(dx_snapshot_idle, NULL);
            return;
        }
        if (dx_trace())
            g_printerr("dxpopup: SNAPSHOT seq=%u %dx%d fits=%d %.1fms accept>=%u%s\n",
                       seq, dx_surface_width(surface), dx_surface_height(surface), fits,
                       (g_get_monotonic_time() - dx_snapshot_started) / 1000.0,
                       dx_accept_seq, again ? " dirty" : "");
        if (!fits) {
            cairo_surface_destroy(surface);
            if (dx_pending_show != 0 && dx_show_ready && dx_snapshot_retries++ < 12) {
                dx_accept_seq = dx_snapshot_seq + 1;
                dx_request_snapshot();
            }
            if (again && dx_view != NULL)
                dx_request_snapshot();
            return;
        }
        if (dx_surface_blank(surface) && dx_snapshot_retries++ < 12) {
            if (dx_trace())
                g_printerr("dxpopup: SNAPSHOT seq=%u blank, dropped\n", seq);
            cairo_surface_destroy(surface);
            dx_accept_seq = dx_snapshot_seq + 1;
            g_idle_add(dx_snapshot_idle, NULL);
            return;
        }
        dx_surface_store(surface, seq);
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
    if (again && dx_view != NULL)
        dx_request_snapshot();
}

static void dx_present_invalidate(void)
{
    if (dx_present != NULL)
        cairo_surface_destroy(dx_present);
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
static cairo_surface_t *dx_composite_frame(void)
{
    cairo_t *cr;
    int width = dx_window_width;
    int height = dx_window_height;
    int source_width;
    int source_height;

    if (dx_surface == NULL || width <= 0 || height <= 0)
        return NULL;
    if (dx_present != NULL && dx_present_width == width && dx_present_height == height &&
        dx_present_seq == dx_surface_seq)
        return dx_present;
    source_width = dx_surface_width(dx_surface);
    source_height = dx_surface_height(dx_surface);
    if (source_width <= 0 || source_height <= 0)
        return NULL;
    /* A surface of the wrong size is a frame for a previous layout; showing it
       scaled is exactly the half-menu skew. Keep the last good frame instead. */
    if (source_width != width || source_height != height)
        return NULL;
    dx_present_invalidate();
    if (dx_argb && dx_surface_image(dx_surface) &&
        cairo_image_surface_get_format(dx_surface) == CAIRO_FORMAT_ARGB32) {
        dx_present = cairo_surface_reference(dx_surface);
    } else {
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
static void dx_frame_capture(int force_full)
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
    if (frame == NULL || !dx_surface_image(frame))
        return;
    cairo_surface_flush(frame);
    data = cairo_image_surface_get_data(frame);
    if (data == NULL)
        return;
    stride = cairo_image_surface_get_stride(frame);
    width = cairo_image_surface_get_width(frame);
    height = cairo_image_surface_get_height(frame);
    if (width <= 0 || height <= 0 || stride <= 0)
        return;
    /* Only clear the pending flag once there is a frame to cut from: a capture
       that finds nothing must leave the last announced frame claimable. */
    dx_frame_changed = 0;
    bottom = height;
    if (!force_full && dx_frame_last != NULL &&
        dx_frame_last_width == width && dx_frame_last_height == height &&
        dx_frame_last_stride == stride) {
        top = -1;
        for (row = 0; row < height; row++) {
            if (memcmp(data + (size_t)row * stride,
                       dx_frame_last + (size_t)row * stride, (size_t)stride) == 0)
                continue;
            if (top < 0)
                top = row;
            bottom = row + 1;
        }
        if (top < 0)
            return;
    }
    if (dx_frame_last == NULL || dx_frame_last_width != width ||
        dx_frame_last_height != height || dx_frame_last_stride != stride) {
        g_free(dx_frame_last);
        dx_frame_last = g_malloc((size_t)stride * (size_t)height);
        if (dx_frame_last == NULL)
            return;
        dx_frame_last_width = width;
        dx_frame_last_height = height;
        dx_frame_last_stride = stride;
    }
    for (row = top; row < bottom; row++)
        memcpy(dx_frame_last + (size_t)row * stride, data + (size_t)row * stride, (size_t)stride);
    band_bytes = (size_t)stride * (size_t)(bottom - top);
    copy = g_malloc(band_bytes);
    if (copy == NULL)
        return;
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
        g_printerr("dxpopup: FRAME %dx%d band y=%d rows=%d %zu bytes\n",
                   width, height, top, bottom - top, band_bytes);
}

/* Only a mapped popup has somewhere to put the frame; the JS presenter owns
   the DRI3/Present call that follows this message. */
static void dx_frame_announce(void)
{
    char text[256];
    Window xid = dx_popup_xid();
    guint seq;

    if (xid == None || !dx_frame_changed || !dx_is_open())
        return;
    pthread_mutex_lock(&dx_lock);
    if (dx_frame_data == NULL || dx_frame_width <= 0 || dx_frame_height <= 0) {
        pthread_mutex_unlock(&dx_lock);
        return;
    }
    seq = dx_frame_seq;
    snprintf(text, sizeof(text),
             "{\"type\":\"frame\",\"seq\":%u,\"window\":%lu,\"width\":%d,\"height\":%d,\"stride\":%d,\"depth\":%d,\"y\":%d}",
             seq, (unsigned long)xid, dx_frame_width, dx_frame_height,
             dx_frame_stride, dx_argb ? 32 : 24, dx_frame_top);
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

static void dx_pin_background(GtkWidget *widget)
{
    GdkWindow *window;

    if (widget == NULL || !gtk_widget_get_realized(widget))
        return;
    window = gtk_widget_get_window(widget);
    if (window == NULL)
        return;
    /* GDK clears a toplevel's background through cairo on expose unless the
       window has no background pattern. That clear ran just after the first
       Present and erased the presented menu: the first-open blip. */
    gtk_widget_set_app_paintable(widget, TRUE);
    G_GNUC_BEGIN_IGNORE_DEPRECATIONS
    gdk_window_set_background_pattern(window, NULL);
    G_GNUC_END_IGNORE_DEPRECATIONS
}

static void dx_on_realize(GtkWidget *widget, gpointer data)
{
    (void)data;
    dx_pin_background(widget);
}

static gboolean dx_on_draw(GtkWidget *widget, cairo_t *cr, gpointer data)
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

static int dx_popup_outside(const GdkEventButton *event)
{
    GdkWindow *window;
    int origin_x = 0;
    int origin_y = 0;

    if (dx_window == NULL)
        return 0;
    window = gtk_widget_get_window(dx_window);
    if (window == NULL)
        return 0;
    gdk_window_get_origin(window, &origin_x, &origin_y);
    return event->x_root < origin_x || event->y_root < origin_y ||
           event->x_root >= origin_x + dx_window_width ||
           event->y_root >= origin_y + dx_window_height;
}

static gboolean dx_on_button(GtkWidget *widget, GdkEventButton *event, gpointer data)
{
    (void)widget;
    (void)data;
    if (dx_trace())
        g_printerr("dxpopup: button %u at %.0f,%.0f widget=%s\n", (unsigned)event->button,
                   event->x, event->y, widget == dx_area ? "area" : "window");
    if (dx_popup_outside(event)) {
        dx_hit(-1, -1, "click");
        /* Pages that do not implement the hit test (toasts, the launcher) must
           still receive the dismissal; a missing function cannot send one. */
        dx_push_message("{\"type\":\"dismiss\"}");
        return TRUE;
    }
    if (event->button == 4 || event->button == 5) {
        if (dx_trace())
            g_printerr("dxpopup: wheel button %u\n", (unsigned)event->button);
        dx_scroll_by(event->button == 4 ? -1 : 1);
        return TRUE;
    }
    if (event->button != 1)
        return FALSE;
    dx_request_focus();
    dx_hit(event->x, event->y, "click");
    return TRUE;
}

static void dx_scroll_by(int direction)
{
    char script[96];

    if (direction == 0)
        return;
    snprintf(script, sizeof(script),
             "window.__dominux_scroll && window.__dominux_scroll(%d)",
             direction * 120);
    dx_eval(script);
}

/* The WebView is offscreen: GTK cannot scroll it, so wheel motion is handed to
   the page, which owns the one scrollable element. */
static gboolean dx_on_scroll(GtkWidget *widget, GdkEventScroll *event, gpointer data)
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
    if (delta == 0.0)
        return TRUE;
    if (dx_trace())
        g_printerr("dxpopup: scroll %.2f\n", delta);
    dx_scroll_by(delta < 0 ? -1 : 1);
    return TRUE;
}

static gboolean dx_on_motion(GtkWidget *widget, GdkEventMotion *event, gpointer data)
{
    int x = (int)event->x;
    int y = (int)event->y;

    (void)widget;
    (void)data;
    if (x == dx_motion_x && y == dx_motion_y)
        return TRUE;
    dx_motion_x = x;
    dx_motion_y = y;
    dx_hit(event->x, event->y, "move");
    return TRUE;
}

static void dx_hit(double x, double y, const char *kind)
{
    char *script;

    if (dx_view == NULL)
        return;
    script = g_strdup_printf("window.__dominux_hit(%d,%d,\"%s\")", (int)x, (int)y, kind);
    webkit_web_view_evaluate_javascript(dx_view, script, -1, NULL, NULL, NULL, NULL, NULL);
    g_free(script);
}

/* A size report is only actionable when it names the sequence of the document
   that is loaded now; a replaced menu may still report its old size. */
static int dx_size_report_for_document(const char *text)
{
    const char *at;

    if (strstr(text, "\"type\":\"size\"") == NULL)
        return 0;
    if (!dx_document_seq_known)
        return 1;
    at = strstr(text, "\"seq\":");
    if (at == NULL)
        return 1;
    return (guint)strtoul(at + 6, NULL, 10) == dx_document_seq;
}

static void dx_on_message(WebKitUserContentManager *manager,
                          WebKitJavascriptResult *result, gpointer data)
{
    JSCValue *value;
    char *text;

    (void)manager;
    (void)data;
    value = webkit_javascript_result_get_js_value(result);
    if (value == NULL)
        return;
    text = jsc_value_to_string(value);
    if (text == NULL)
        return;
    if (dx_pending_show == 1 && dx_size_report_for_document(text)) {
        dx_pending_show = 2;
        dx_show_ready = 0;
        dx_accept_seq = dx_snapshot_seq + 1;
        if (dx_trace())
            g_printerr("dxpopup: SIZE seq=%u pending=2 accept>=%u\n",
                       dx_document_seq, dx_accept_seq);
    }
    dx_push_message(text);
    g_free(text);
}

static void dx_push_message(const char *text)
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
    if (length >= DX_POPUP_SLOT_BYTES)
        length = DX_POPUP_SLOT_BYTES - 1;
    memcpy(dx_slots[index], text, length);
    dx_slots[index][length] = '\0';
    dx_slot_count += 1;
    pthread_mutex_unlock(&dx_lock);
}

#endif
