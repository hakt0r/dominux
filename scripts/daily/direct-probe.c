/* direct-probe — fullscreen dma-buf PresentPixmap on the KMS direct-scanout
 * path, scanout transitions, and optional flip cadence.
 *
 * Builds gbm linear XRGB8888 buffers, attaches them with DRI3 PixmapFromBuffer,
 * hides the cursor and presents a fullscreen override-redirect window. It
 * checks CompleteNotify mode == Flip, verifies captured pixels, overlays a
 * window (leaving direct scanout), returns to Flip with a second buffer, and
 * finally unmaps the fullscreen window to check there are no stale pixels.
 */

#define _POSIX_C_SOURCE 200809L

#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <gbm.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

#include "probe_common.h"
#include "probe_x11.h"

#define DRI3_PIXMAP_FROM_BUFFER 2
#define XFIXES_HIDE_CURSOR 29
#define XFIXES_SHOW_CURSOR 30

#define PRESENT_PIXMAP 1
#define PRESENT_NOTIFY_MSC 2
#define PRESENT_SELECT_INPUT 3
#define MASK_COMPLETE 2
#define KIND_PIXMAP 0
#define KIND_NOTIFY_MSC 1
#define MODE_COPY 0
#define MODE_FLIP 1
#define MODE_SKIP 2
#define MODE_SUBOPTIMAL_COPY 3

typedef struct {
    Display *dpy;
    Display *view;
    Display *raw;
    int fd;
    Window root;
    int screen_w;
    int screen_h;
    int present;
    int dri3;
    int xfixes;
    uint32_t serial;
} client;

typedef struct {
    struct gbm_device *device;
    int drm_fd;
    struct gbm_bo *bo;
    int fd;
    uint32_t width;
    uint32_t height;
    uint32_t stride;
    uint32_t pixmap;
} dmabuf;

typedef struct {
    uint32_t eid;
    uint32_t window;
    uint32_t serial;
    uint16_t kind;
    uint16_t mode;
    uint64_t ust;
    uint64_t msc;
    uint64_t arrival;
} completion;

typedef struct {
    int frames;
    double refresh_hz;
    double tolerance_pct;
    int max_drops;
    int max_late;
    const char *log_path;
    int require_log;
} options;

static int on_x_error(Display *dpy, XErrorEvent *event)
{
    (void)dpy;
    (void)event;
    return 0;
}

static int send_xfixes(client *c, int minor)
{
    probe_request q;
    probe_req_begin(&q, c->xfixes, minor);
    return probe_send_request(c->fd, &q);
}

static int present_select(client *c, uint32_t eid, uint32_t window, uint32_t mask)
{
    probe_request q;
    probe_req_begin(&q, c->present, PRESENT_SELECT_INPUT);
    probe_put32(&q, eid);
    probe_put32(&q, window);
    probe_put32(&q, mask);
    return probe_send_request(c->fd, &q);
}

static int present_notify_msc(client *c, uint32_t window, uint32_t serial, uint64_t target)
{
    probe_request q;
    probe_req_begin(&q, c->present, PRESENT_NOTIFY_MSC);
    probe_put32(&q, window);
    probe_put32(&q, serial);
    probe_put32(&q, 0);
    probe_put64(&q, target);
    probe_put64(&q, 0);
    probe_put64(&q, 0);
    return probe_send_request(c->fd, &q);
}

static int present_pixmap(client *c, uint32_t window, uint32_t pixmap, uint32_t serial,
                          uint64_t target)
{
    probe_request q;
    probe_req_begin(&q, c->present, PRESENT_PIXMAP);
    probe_put32(&q, window);
    probe_put32(&q, pixmap);
    probe_put32(&q, serial);
    probe_put32(&q, 0);
    probe_put32(&q, 0);
    probe_put16(&q, 0);
    probe_put16(&q, 0);
    probe_put32(&q, 0);
    probe_put32(&q, 0);
    probe_put32(&q, 0);
    probe_put32(&q, 0);
    probe_put32(&q, 0);
    probe_put64(&q, target);
    probe_put64(&q, 0);
    probe_put64(&q, 0);
    return probe_send_request(c->fd, &q);
}

static int dri3_pixmap_from_buffer(client *c, dmabuf *buf)
{
    probe_request q;
    probe_req_begin(&q, c->dri3, DRI3_PIXMAP_FROM_BUFFER);
    probe_put32(&q, buf->pixmap);
    probe_put32(&q, (uint32_t)c->root);
    probe_put32(&q, buf->stride * buf->height);
    probe_put16(&q, (uint16_t)buf->width);
    probe_put16(&q, (uint16_t)buf->height);
    probe_put16(&q, (uint16_t)buf->stride);
    q.b[q.n++] = 24;
    q.b[q.n++] = 32;
    return probe_send_with_fd(c->fd, &q, buf->fd);
}

static int wait_completion(client *c, int want_kind, completion *out, int timeout_ms)
{
    uint64_t deadline = probe_now_ms() + (uint64_t)(timeout_ms > 0 ? timeout_ms : 0);
    for (;;) {
        uint64_t now = probe_now_ms();
        int remaining = (int)(deadline > now ? deadline - now : 0);
        size_t length = 0;
        uint8_t *packet = probe_read_packet(c->fd, remaining, &length);
        if (packet == NULL) {
            fprintf(stderr, "direct-probe: timed out waiting for Present completion\n");
            return -1;
        }
        if (packet[0] == 0) {
            fprintf(stderr, "direct-probe: server error %d seq=%u\n", packet[1], probe_rd16(packet + 2));
            free(packet);
            return -1;
        }
        if (packet[0] == 35 && length >= 40 && packet[1] == (uint8_t)c->present &&
            probe_rd16(packet + 8) == 1) {
            uint16_t kind = packet[10];
            if (want_kind < 0 || kind == (uint16_t)want_kind) {
                out->kind = kind;
                out->mode = packet[11];
                out->eid = probe_rd32(packet + 12);
                out->window = probe_rd32(packet + 16);
                out->serial = probe_rd32(packet + 20);
                out->ust = probe_rd64(packet + 24);
                out->msc = probe_rd64(packet + 32);
                out->arrival = probe_now_us();
                free(packet);
                return 0;
            }
        }
        free(packet);
        if (probe_now_ms() >= deadline) return -1;
    }
}

static int dmabuf_create(dmabuf *buf, const char *render_node, int width, int height,
                         unsigned char r, unsigned char g, unsigned char b)
{
    memset(buf, 0, sizeof(*buf));
    buf->fd = -1;
    buf->drm_fd = -1;
    buf->drm_fd = open(render_node, O_RDWR | O_CLOEXEC);
    if (buf->drm_fd < 0) {
        perror("direct-probe: open render node");
        return -1;
    }
    buf->device = gbm_create_device(buf->drm_fd);
    if (buf->device == NULL) return -1;
    buf->bo = gbm_bo_create(buf->device, (uint32_t)width, (uint32_t)height, GBM_FORMAT_XRGB8888,
                            GBM_BO_USE_SCANOUT | GBM_BO_USE_LINEAR);
    if (buf->bo == NULL) return -1;
    buf->width = gbm_bo_get_width(buf->bo);
    buf->height = gbm_bo_get_height(buf->bo);
    buf->stride = gbm_bo_get_stride(buf->bo);
    buf->fd = gbm_bo_get_fd(buf->bo);
    if (buf->fd < 0) return -1;
    void *map_data = NULL;
    uint32_t map_stride = 0;
    void *addr = gbm_bo_map(buf->bo, 0, 0, buf->width, buf->height, GBM_BO_TRANSFER_WRITE,
                            &map_stride, &map_data);
    if (addr == NULL) return -1;
    for (uint32_t y = 0; y < buf->height; y++) {
        uint8_t *row = (uint8_t *)addr + (size_t)y * map_stride;
        for (uint32_t x = 0; x < buf->width; x++) {
            row[x * 4 + 0] = b;
            row[x * 4 + 1] = g;
            row[x * 4 + 2] = r;
            row[x * 4 + 3] = 0xff;
        }
    }
    gbm_bo_unmap(buf->bo, map_data);
    return 0;
}

static void dmabuf_destroy(dmabuf *buf)
{
    if (buf->fd >= 0) close(buf->fd);
    if (buf->bo != NULL) gbm_bo_destroy(buf->bo);
    if (buf->device != NULL) gbm_device_destroy(buf->device);
    if (buf->drm_fd >= 0) close(buf->drm_fd);
    memset(buf, 0, sizeof(*buf));
    buf->fd = -1;
    buf->drm_fd = -1;
}

static int wait_pixel(client *c, int x, int y, probe_rgb want, int tolerance, probe_rgb *got_out)
{
    uint64_t deadline = probe_now_ms() + 2500;
    probe_rgb got = {0, 0, 0};
    for (;;) {
        XImage *image = probe_get_image(c->view, c->root, x, y, 1, 1);
        if (image == NULL) return -1;
        probe_image_pixel(image, 0, 0, &got);
        XDestroyImage(image);
        if (got_out != NULL) *got_out = got;
        if (probe_close_rgb(got, want, tolerance)) return 0;
        if (probe_now_ms() >= deadline) return -1;
        probe_sleep_us(40000);
    }
}

static int notify_once(client *c, uint32_t window, uint64_t target, completion *out)
{
    uint32_t serial = c->serial++;
    if (present_notify_msc(c, window, serial, target) != 0) return -1;
    return wait_completion(c, KIND_NOTIFY_MSC, out, 4000);
}

static int measure_period(client *c, uint32_t window, double *period_out)
{
    completion now;
    if (notify_once(c, window, 0, &now) != 0) return -1;
    completion a;
    if (present_notify_msc(c, window, c->serial++, now.msc + 6) != 0) return -1;
    if (wait_completion(c, KIND_NOTIFY_MSC, &a, 4000) != 0) return -1;
    completion b;
    if (present_notify_msc(c, window, c->serial++, a.msc + 12) != 0) return -1;
    if (wait_completion(c, KIND_NOTIFY_MSC, &b, 4000) != 0) return -1;
    if (b.msc <= a.msc || b.ust <= a.ust) return -1;
    *period_out = (double)(b.ust - a.ust) / (double)(b.msc - a.msc);
    return 0;
}

static int log_has_direct_scanout(const char *path)
{
    FILE *file = fopen(path, "rb");
    if (file == NULL) return -1;
    static const char needle[] = "direct scanout";
    char line[1024];
    int found = 0;
    while (fgets(line, sizeof(line), file) != NULL) {
        if (strstr(line, needle) != NULL) { found = 1; break; }
    }
    fclose(file);
    return found;
}

static int run_transitions(client *c, dmabuf *a, dmabuf *b, Window fullscreen, uint32_t eid,
                           probe_rgb color_a, probe_rgb color_b, probe_rgb backdrop,
                           int *leave_direct_failures)
{
    if (present_select(c, eid, (uint32_t)fullscreen, MASK_COMPLETE) != 0) return -1;
    int cx = c->screen_w / 2;
    int cy = c->screen_h / 2;
    int failures = 0;

    if (present_pixmap(c, (uint32_t)fullscreen, a->pixmap, c->serial++, 0) != 0) return -1;
    completion done;
    if (wait_completion(c, KIND_PIXMAP, &done, 5000) != 0) {
        printf("FAIL: first fullscreen dma-buf present produced no completion\n");
        return failures + 1;
    }
    if (done.mode != MODE_FLIP) {
        printf("FAIL: fullscreen dma-buf presented mode=%u, expected Flip (direct scanout rejected)\n",
               (unsigned)done.mode);
        failures++;
    } else {
        printf("DIRECT flip ok msc=%llu size=%dx%d\n",
               (unsigned long long)done.msc, c->screen_w, c->screen_h);
    }
    probe_rgb got = {0, 0, 0};
    if (wait_pixel(c, cx, cy, color_a, 6, &got) != 0) {
        printf("FAIL: captured pixel rgb(%u,%u,%u), expected direct buffer rgb(%u,%u,%u)\n",
               got.r, got.g, got.b, color_a.r, color_a.g, color_a.b);
        failures++;
    } else {
        printf("DIRECT readback direct-content ok\n");
    }

    XSetWindowAttributes oa;
    memset(&oa, 0, sizeof(oa));
    oa.override_redirect = True;
    oa.background_pixel = 0x00c800;
    Window overlay = XCreateWindow(c->dpy, c->root, 100, 100, 160, 120, 0, CopyFromParent,
                                   InputOutput, CopyFromParent, CWOverrideRedirect | CWBackPixel, &oa);
    XMapRaised(c->dpy, overlay);
    XFlush(c->dpy);
    probe_rgb green = { 0, 200, 0 };
    if (wait_pixel(c, 180, 160, green, 6, &got) != 0) {
        printf("FAIL: overlay window did not appear over the direct buffer\n");
        failures++;
    } else {
        printf("DIRECT overlay composed ok\n");
    }
    probe_sleep_us(120000);
    if (wait_pixel(c, cx, cy, color_a, 6, &got) != 0) {
        printf("FAIL: direct buffer content changed/lost after leaving direct scanout\n");
        failures++;
    }

    XDestroyWindow(c->dpy, overlay);
    XFlush(c->dpy);
    probe_sleep_us(120000);
    if (present_pixmap(c, (uint32_t)fullscreen, b->pixmap, c->serial++, 0) != 0) return -1;
    if (wait_completion(c, KIND_PIXMAP, &done, 5000) != 0) {
        printf("FAIL: second fullscreen dma-buf present produced no completion\n");
        return failures + 1;
    }
    if (done.mode != MODE_FLIP) {
        printf("FAIL: returning to direct scanout gave mode=%u, expected Flip\n", (unsigned)done.mode);
        failures++;
    } else {
        printf("DIRECT flip-return ok msc=%llu\n", (unsigned long long)done.msc);
    }
    if (wait_pixel(c, cx, cy, color_b, 6, &got) != 0) {
        printf("FAIL: captured pixel rgb(%u,%u,%u), expected second buffer rgb(%u,%u,%u)\n",
               got.r, got.g, got.b, color_b.r, color_b.g, color_b.b);
        failures++;
    } else {
        printf("DIRECT readback second-buffer ok\n");
    }

    XUnmapWindow(c->dpy, fullscreen);
    XFlush(c->dpy);
    probe_sleep_us(150000);
    if (wait_pixel(c, cx, cy, backdrop, 6, &got) != 0) {
        printf("FAIL: stale direct-scanout pixels after unmap rgb(%u,%u,%u), expected backdrop rgb(%u,%u,%u)\n",
               got.r, got.g, got.b, backdrop.r, backdrop.g, backdrop.b);
        failures++;
    } else {
        printf("DIRECT unmap-restored ok\n");
    }
    *leave_direct_failures = failures;
    return 0;
}

static int run_cadence(client *c, dmabuf *a, dmabuf *b, Window fullscreen, const options *opts,
                       int failures)
{
    double measured = 0.0;
    if (measure_period(c, (uint32_t)fullscreen, &measured) != 0) {
        printf("FAIL: could not measure the vblank period on the direct path\n");
        return failures + 1;
    }
    double nominal = opts->refresh_hz > 0.0 ? 1000000.0 / opts->refresh_hz : measured;
    printf("DIRECT clock nominal_us=%.1f measured_us=%.1f source=%s\n",
           nominal, measured, opts->refresh_hz > 0.0 ? "flag" : "measured");
    if (fabs(measured - nominal) > nominal * (opts->tolerance_pct / 100.0)) {
        printf("FAIL: measured vblank %.1fus misses nominal %.1fus by more than %.2f%%\n",
               measured, nominal, opts->tolerance_pct);
        failures++;
    }
    completion prev;
    if (notify_once(c, (uint32_t)fullscreen, 0, &prev) != 0) return failures + 1;
    double sum = 0.0;
    double max_interval = 0.0;
    int samples = 0;
    int drops = 0;
    int duplicates = 0;
    int late = 0;
    int flips = 0;
    for (int i = 0; i < opts->frames; i++) {
        dmabuf *next = (i & 1) == 0 ? a : b;
        uint64_t target = prev.msc + 1;
        if (present_pixmap(c, (uint32_t)fullscreen, next->pixmap, c->serial++, target) != 0) return failures + 1;
        completion done;
        if (wait_completion(c, KIND_PIXMAP, &done, 5000) != 0) {
            printf("FAIL: direct present %d produced no completion\n", i);
            return failures + 1;
        }
        if (done.mode != MODE_FLIP) {
            printf("FAIL: direct present %d mode=%u, expected Flip\n", i, (unsigned)done.mode);
            failures++;
        } else {
            flips++;
        }
        if (done.msc > prev.msc + 1) drops += (int)(done.msc - prev.msc - 1);
        if (done.msc == prev.msc) duplicates++;
        double us = done.ust > prev.ust ? (double)(done.ust - prev.ust) : 0.0;
        if (us > 0.0) {
            sum += us;
            samples++;
            if (us > max_interval) max_interval = us;
            if (us > nominal * 1.5) late++;
        }
        prev = done;
    }
    double mean = samples > 0 ? sum / (double)samples : 0.0;
    double fps = mean > 0.0 ? 1000000.0 / mean : 0.0;
    double deviation = nominal > 0.0 ? fabs(mean - nominal) / nominal * 100.0 : 0.0;
    printf("DIRECT cadence frames=%d mean_us=%.1f max_us=%.1f fps=%.2f deviation_pct=%.2f "
           "drops=%d duplicates=%d late=%d flips=%d/%d\n",
           opts->frames, mean, max_interval, fps, deviation, drops, duplicates, late, flips, opts->frames);
    if (duplicates > 0) {
        printf("FAIL: %d duplicated MSC completions on direct scanout\n", duplicates);
        failures++;
    }
    if (drops > opts->max_drops) {
        printf("FAIL: %d dropped frames on direct scanout (allowed %d)\n", drops, opts->max_drops);
        failures++;
    }
    if (late > opts->max_late) {
        printf("FAIL: %d late intervals on direct scanout (allowed %d)\n", late, opts->max_late);
        failures++;
    }
    if (deviation > opts->tolerance_pct) {
        printf("FAIL: direct mean cadence %.1fus deviates %.2f%% from nominal %.1fus\n",
               mean, deviation, nominal);
        failures++;
    }
    if (flips != opts->frames) {
        failures++;
    }
    return failures;
}

static int parse_options(int argc, char **argv, options *opts, const char **render_node)
{
    opts->frames = 1;
    opts->refresh_hz = 0.0;
    opts->tolerance_pct = 8.0;
    opts->max_drops = 0;
    opts->max_late = 0;
    opts->log_path = NULL;
    opts->require_log = 0;
    *render_node = "/dev/dri/renderD128";
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--render-node") == 0 && i + 1 < argc) *render_node = argv[++i];
        else if (strcmp(argv[i], "--frames") == 0 && i + 1 < argc) opts->frames = atoi(argv[++i]);
        else if (strcmp(argv[i], "--refresh-hz") == 0 && i + 1 < argc) opts->refresh_hz = atof(argv[++i]);
        else if (strcmp(argv[i], "--tolerance") == 0 && i + 1 < argc) opts->tolerance_pct = atof(argv[++i]);
        else if (strcmp(argv[i], "--max-drops") == 0 && i + 1 < argc) opts->max_drops = atoi(argv[++i]);
        else if (strcmp(argv[i], "--max-late") == 0 && i + 1 < argc) opts->max_late = atoi(argv[++i]);
        else if (strcmp(argv[i], "--log") == 0 && i + 1 < argc) opts->log_path = argv[++i];
        else if (strcmp(argv[i], "--require-log") == 0) opts->require_log = 1;
        else if (strcmp(argv[i], "-h") == 0 || strcmp(argv[i], "--help") == 0) {
            printf("usage: direct-probe [--render-node PATH] [--frames N] [--refresh-hz HZ]\n"
                   "                    [--tolerance PCT] [--max-drops N] [--max-late N]\n"
                   "                    [--log FILE --require-log]\n");
            exit(0);
        } else {
            fprintf(stderr, "direct-probe: unknown argument: %s\n", argv[i]);
            return -1;
        }
    }
    if (opts->frames < 1) {
        fprintf(stderr, "direct-probe: --frames must be positive\n");
        return -1;
    }
    return 0;
}

int main(int argc, char **argv)
{
    options opts;
    const char *render_node = NULL;
    if (parse_options(argc, argv, &opts, &render_node) != 0) return 2;
    client c;
    memset(&c, 0, sizeof(c));
    c.dpy = XOpenDisplay(NULL);
    if (c.dpy == NULL) {
        fprintf(stderr, "direct-probe: cannot open DISPLAY\n");
        return 1;
    }
    c.root = DefaultRootWindow(c.dpy);
    c.screen_w = DisplayWidth(c.dpy, DefaultScreen(c.dpy));
    c.screen_h = DisplayHeight(c.dpy, DefaultScreen(c.dpy));
    int event = 0, error = 0;
    if (!XQueryExtension(c.dpy, "Present", &c.present, &event, &error)) c.present = -1;
    if (!XQueryExtension(c.dpy, "DRI3", &c.dri3, &event, &error)) c.dri3 = -1;
    if (!XQueryExtension(c.dpy, "XFIXES", &c.xfixes, &event, &error)) c.xfixes = -1;
    XSetErrorHandler(on_x_error);
    c.view = XOpenDisplay(NULL);
    if (c.view == NULL) {
        fprintf(stderr, "direct-probe: cannot open the readback display\n");
        return 1;
    }
    c.raw = XOpenDisplay(NULL);
    if (c.raw == NULL) {
        fprintf(stderr, "direct-probe: cannot open the raw display\n");
        return 1;
    }
    c.fd = ConnectionNumber(c.raw);
    XSync(c.dpy, False);
    if (c.present < 0 || c.dri3 < 0 || c.xfixes < 0) {
        printf("SKIP: direct scanout needs Present, DRI3 and XFIXES\n");
        XCloseDisplay(c.dpy);
        return 77;
    }

    dmabuf a;
    dmabuf b;
    probe_rgb color_a = { 200, 30, 30 };
    probe_rgb color_b = { 30, 180, 60 };
    probe_rgb backdrop = { 24, 60, 120 };
    if (dmabuf_create(&a, render_node, c.screen_w, c.screen_h,
                      color_a.r, color_a.g, color_a.b) != 0) {
        printf("SKIP: gbm dma-buf allocation failed on %s\n", render_node);
        dmabuf_destroy(&a);
        XCloseDisplay(c.dpy);
        return 77;
    }
    if (dmabuf_create(&b, render_node, c.screen_w, c.screen_h,
                      color_b.r, color_b.g, color_b.b) != 0) {
        printf("SKIP: second gbm dma-buf allocation failed on %s\n", render_node);
        dmabuf_destroy(&a);
        dmabuf_destroy(&b);
        XCloseDisplay(c.dpy);
        return 77;
    }
    a.pixmap = probe_alloc_id(c.raw);
    b.pixmap = probe_alloc_id(c.raw);
    uint32_t eid = probe_alloc_id(c.raw);

    XSetWindowAttributes bg_attrs;
    memset(&bg_attrs, 0, sizeof(bg_attrs));
    bg_attrs.override_redirect = True;
    bg_attrs.background_pixel = 0x183c78;
    Window backdrop_window = XCreateWindow(c.dpy, c.root, 0, 0, (unsigned)c.screen_w, (unsigned)c.screen_h,
                                           0, CopyFromParent, InputOutput, CopyFromParent,
                                           CWOverrideRedirect | CWBackPixel, &bg_attrs);
    XMapRaised(c.dpy, backdrop_window);

    XSetWindowAttributes fg_attrs;
    memset(&fg_attrs, 0, sizeof(fg_attrs));
    fg_attrs.override_redirect = True;
    fg_attrs.background_pixmap = None;
    Window fullscreen = XCreateWindow(c.dpy, c.root, 0, 0, (unsigned)c.screen_w, (unsigned)c.screen_h,
                                      0, 24, InputOutput, CopyFromParent,
                                      CWOverrideRedirect | CWBackPixmap, &fg_attrs);
    XMapRaised(c.dpy, fullscreen);
    XSync(c.dpy, False);

    send_xfixes(&c, XFIXES_HIDE_CURSOR);
    XFlush(c.dpy);
    if (dri3_pixmap_from_buffer(&c, &a) != 0 || dri3_pixmap_from_buffer(&c, &b) != 0) {
        fprintf(stderr, "direct-probe: DRI3 PixmapFromBuffer send failed\n");
        return 1;
    }

    int failures = 0;
    int transition_failures = 0;
    if (run_transitions(&c, &a, &b, fullscreen, eid, color_a, color_b, backdrop,
                        &transition_failures) != 0) {
        printf("FAIL: direct scanout transition test aborted\n");
        failures++;
    } else {
        failures += transition_failures;
    }

    /* The fullscreen window is unmapped by run_transitions, so re-map it for
     * the cadence loop. */
    if (opts.frames > 1) {
        XMapRaised(c.dpy, fullscreen);
        XFlush(c.dpy);
        probe_sleep_us(120000);
        failures = run_cadence(&c, &a, &b, fullscreen, &opts, failures);
        XUnmapWindow(c.dpy, fullscreen);
        XFlush(c.dpy);
    }

    if (opts.require_log) {
        if (opts.log_path == NULL) {
            printf("FAIL: --require-log needs --log FILE\n");
            failures++;
        } else {
            int found = log_has_direct_scanout(opts.log_path);
            if (found != 1) {
                printf("FAIL: server log %s has no 'direct scanout' line\n", opts.log_path);
                failures++;
            } else {
                printf("DIRECT log-line ok\n");
            }
        }
    }

    send_xfixes(&c, XFIXES_SHOW_CURSOR);
    XFlush(c.dpy);
    XDestroyWindow(c.dpy, fullscreen);
    XDestroyWindow(c.dpy, backdrop_window);
    XFlush(c.dpy);
    dmabuf_destroy(&a);
    dmabuf_destroy(&b);
    XCloseDisplay(c.view);
    close(c.fd);
    printf("DIRECT RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}
