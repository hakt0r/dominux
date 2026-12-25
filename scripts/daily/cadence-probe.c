/* cadence-probe — Present CompleteNotify MSC cadence, target_msc pacing and
 * divisor alignment on a running dominux display.
 *
 * It presents one pixmap per vblank with an explicit target_msc, records every
 * CompleteNotify (MSC/UST/mode), and fails on duplicated MSC, dropped frames,
 * a cadence that misses the panel period, or a missed target. The nominal
 * period is either --refresh-hz or measured from two scheduled NotifyMSC
 * completions, so nothing hardcodes 120 Hz.
 */

#define _POSIX_C_SOURCE 200809L

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

#include "probe_common.h"

#define PRESENT_QUERY_VERSION 0
#define PRESENT_QUERY_CAPABILITIES 4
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

#define MAX_SAMPLES 4096
#define DEFAULT_FRAMES 120
#define EVENT_TIMEOUT_MS 5000

typedef struct {
    Display *dpy;
    int fd;
    Window root;
    int width;
    int height;
    int present;
    int errors;
} client;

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
    double value[MAX_SAMPLES];
    size_t count;
} samples;

typedef struct {
    int frames;
    double refresh_hz;
    double tolerance_pct;
    int max_drops;
    int max_late;
} options;

static int on_x_error(Display *dpy, XErrorEvent *event)
{
    (void)dpy;
    (void)event;
    return 0;
}

static uint8_t *read_query_packet(client *c, probe_request *q, size_t *length_out)
{
    if (probe_send_request(c->fd, q) != 0) return NULL;
    size_t length = 0;
    uint8_t *packet = probe_read_packet(c->fd, EVENT_TIMEOUT_MS, &length);
    if (packet == NULL) return NULL;
    if (packet[0] == 0) {
        fprintf(stderr, "cadence-probe: server error %d seq=%u\n", packet[1], probe_rd16(packet + 2));
        free(packet);
        return NULL;
    }
    if (packet[0] != 1) {
        fprintf(stderr, "cadence-probe: expected a reply, got packet type %u\n", packet[0]);
        free(packet);
        return NULL;
    }
    *length_out = length;
    return packet;
}

/* DominUX writes reply bodies after the 32-byte header; Xorg puts these
 * fields in the header itself. Accept both so the probe runs on either. */
static int query_present_version(client *c, uint32_t *major, uint32_t *minor)
{
    probe_request q;
    probe_req_begin(&q, c->present, PRESENT_QUERY_VERSION);
    probe_put32(&q, 1);
    probe_put32(&q, 4);
    size_t length = 0;
    uint8_t *packet = read_query_packet(c, &q, &length);
    if (packet == NULL) return -1;
    if (length >= 40) {
        *major = probe_rd32(packet + 32);
        *minor = probe_rd32(packet + 36);
    } else if (length >= 32) {
        *major = probe_rd32(packet + 8);
        *minor = probe_rd32(packet + 12);
    } else {
        free(packet);
        return -1;
    }
    free(packet);
    return 0;
}

static int query_capabilities(client *c, uint32_t *caps)
{
    probe_request q;
    probe_req_begin(&q, c->present, PRESENT_QUERY_CAPABILITIES);
    probe_put32(&q, 0);
    size_t length = 0;
    uint8_t *packet = read_query_packet(c, &q, &length);
    if (packet == NULL) return -1;
    if (length >= 36) *caps = probe_rd32(packet + 32);
    else if (length >= 32) *caps = probe_rd32(packet + 8);
    else { free(packet); return -1; }
    free(packet);
    return 0;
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

static int present_notify_msc(client *c, uint32_t window, uint32_t serial,
                              uint64_t target, uint64_t divisor, uint64_t remainder)
{
    probe_request q;
    probe_req_begin(&q, c->present, PRESENT_NOTIFY_MSC);
    probe_put32(&q, window);
    probe_put32(&q, serial);
    probe_put32(&q, 0);
    probe_put64(&q, target);
    probe_put64(&q, divisor);
    probe_put64(&q, remainder);
    return probe_send_request(c->fd, &q);
}

static int present_pixmap(client *c, uint32_t window, uint32_t pixmap, uint32_t serial,
                          uint32_t options, uint64_t target, uint64_t divisor, uint64_t remainder)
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
    probe_put32(&q, options);
    probe_put32(&q, 0);
    probe_put64(&q, target);
    probe_put64(&q, divisor);
    probe_put64(&q, remainder);
    return probe_send_request(c->fd, &q);
}

static int parse_complete(const uint8_t *packet, size_t length, completion *out)
{
    if (length < 40 || packet[0] != 35) return -1;
    if (probe_rd16(packet + 8) != 1) return -1;
    out->kind = packet[10];
    out->mode = packet[11];
    out->eid = probe_rd32(packet + 12);
    out->window = probe_rd32(packet + 16);
    out->serial = probe_rd32(packet + 20);
    out->ust = probe_rd64(packet + 24);
    out->msc = probe_rd64(packet + 32);
    out->arrival = probe_now_us();
    return 0;
}

static const char *complete_name(int kind)
{
    return kind == KIND_NOTIFY_MSC ? "NotifyMSC" : "Pixmap";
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
            fprintf(stderr, "cadence-probe: timed out waiting for a %s completion\n", complete_name(want_kind));
            return -1;
        }
        if (packet[0] == 0) {
            fprintf(stderr, "cadence-probe: server error %d seq=%u while waiting\n",
                    packet[1], probe_rd16(packet + 2));
            free(packet);
            return -1;
        }
        completion parsed;
        if (packet[0] == 35 && length >= 40 && packet[1] == (uint8_t)c->present &&
            parse_complete(packet, length, &parsed) == 0) {
            if (want_kind < 0 || parsed.kind == (uint16_t)want_kind) {
                *out = parsed;
                free(packet);
                return 0;
            }
        }
        free(packet);
        if (probe_now_ms() >= deadline) {
            fprintf(stderr, "cadence-probe: timed out waiting for a %s completion\n", complete_name(want_kind));
            return -1;
        }
    }
}

static int notify_once(client *c, uint32_t window, uint32_t *serial, uint64_t target, completion *out)
{
    if (present_notify_msc(c, window, (*serial)++, target, 0, 0) != 0) return -1;
    return wait_completion(c, KIND_NOTIFY_MSC, out, EVENT_TIMEOUT_MS);
}

static int setup_window(client *c, Window *window, Pixmap *pixmap, GC *gc, uint32_t *eid)
{
    XSetWindowAttributes attrs;
    memset(&attrs, 0, sizeof(attrs));
    attrs.override_redirect = True;
    attrs.background_pixel = 0;
    *window = XCreateWindow(c->dpy, c->root, 40, 40, 640, 480, 0, CopyFromParent,
                            InputOutput, CopyFromParent, CWOverrideRedirect | CWBackPixel, &attrs);
    if (*window == 0) return -1;
    XMapRaised(c->dpy, *window);
    *pixmap = XCreatePixmap(c->dpy, c->root, 640, 480, 24);
    if (*pixmap == 0) return -1;
    *gc = XCreateGC(c->dpy, *pixmap, 0, NULL);
    if (*gc == NULL) return -1;
    XSync(c->dpy, False);
    *eid = (uint32_t)XAllocID(c->dpy);
    return 0;
}

static void paint_pixmap(client *c, Pixmap pixmap, GC gc, int frame)
{
    unsigned long color = (unsigned long)((frame * 7919) & 0xffffff);
    XSetForeground(c->dpy, gc, color);
    XFillRectangle(c->dpy, pixmap, gc, 0, 0, 640, 480);
    XFlush(c->dpy);
}

static void sample_add(samples *s, double value)
{
    if (s->count < MAX_SAMPLES) s->value[s->count++] = value;
}

static int compare_double(const void *a, const void *b)
{
    double left = *(const double *)a;
    double right = *(const double *)b;
    return left < right ? -1 : left > right ? 1 : 0;
}

static double percentile(samples *s, double fraction)
{
    if (s->count == 0) return 0.0;
    size_t index = (size_t)(fraction * (double)(s->count - 1) + 0.5);
    if (index >= s->count) index = s->count - 1;
    return s->value[index];
}

static double mean_of(const samples *s)
{
    double total = 0.0;
    for (size_t i = 0; i < s->count; i++) total += s->value[i];
    return s->count == 0 ? 0.0 : total / (double)s->count;
}

static int parse_options(int argc, char **argv, options *opts)
{
    opts->frames = DEFAULT_FRAMES;
    opts->refresh_hz = 0.0;
    opts->tolerance_pct = 5.0;
    opts->max_drops = 0;
    opts->max_late = 0;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--frames") == 0 && i + 1 < argc) opts->frames = atoi(argv[++i]);
        else if (strcmp(argv[i], "--refresh-hz") == 0 && i + 1 < argc) opts->refresh_hz = atof(argv[++i]);
        else if (strcmp(argv[i], "--tolerance") == 0 && i + 1 < argc) opts->tolerance_pct = atof(argv[++i]);
        else if (strcmp(argv[i], "--max-drops") == 0 && i + 1 < argc) opts->max_drops = atoi(argv[++i]);
        else if (strcmp(argv[i], "--max-late") == 0 && i + 1 < argc) opts->max_late = atoi(argv[++i]);
        else if (strcmp(argv[i], "-h") == 0 || strcmp(argv[i], "--help") == 0) {
            printf("usage: cadence-probe [--frames N] [--refresh-hz HZ] [--tolerance PCT]\n"
                   "                     [--max-drops N] [--max-late N]\n");
            exit(0);
        } else {
            fprintf(stderr, "cadence-probe: unknown argument: %s\n", argv[i]);
            return -1;
        }
    }
    if (opts->frames < 8) {
        fprintf(stderr, "cadence-probe: --frames must be at least 8\n");
        return -1;
    }
    if (opts->refresh_hz < 0.0 || opts->refresh_hz > 1000.0) {
        fprintf(stderr, "cadence-probe: --refresh-hz out of range\n");
        return -1;
    }
    return 0;
}

static int test_clock(client *c, uint32_t window, uint32_t *serial, double *measured_period,
                      int failures)
{
    completion now;
    if (notify_once(c, window, serial, 0, &now) != 0) return failures + 100;
    completion a;
    if (present_notify_msc(c, window, (*serial)++, now.msc + 6, 0, 0) != 0) return failures + 100;
    if (wait_completion(c, KIND_NOTIFY_MSC, &a, EVENT_TIMEOUT_MS) != 0) return failures + 100;
    completion b;
    if (present_notify_msc(c, window, (*serial)++, a.msc + 12, 0, 0) != 0) return failures + 100;
    if (wait_completion(c, KIND_NOTIFY_MSC, &b, EVENT_TIMEOUT_MS) != 0) return failures + 100;
    if (b.msc <= a.msc || b.ust <= a.ust) {
        printf("FAIL: NotifyMSC did not advance (a.msc=%llu b.msc=%llu)\n",
               (unsigned long long)a.msc, (unsigned long long)b.msc);
        return failures + 1;
    }
    double period = (double)(b.ust - a.ust) / (double)(b.msc - a.msc);
    *measured_period = period;
    printf("CADENCE clock msc_a=%llu msc_b=%llu measured_us=%.1f\n",
           (unsigned long long)a.msc, (unsigned long long)b.msc, period);
    if (a.msc != now.msc + 6) {
        printf("WARN: scheduled NotifyMSC landed at %llu, wanted %llu\n",
               (unsigned long long)a.msc, (unsigned long long)(now.msc + 6));
    }
    if (b.msc != a.msc + 12) {
        printf("FAIL: scheduled NotifyMSC drifted: wanted %llu got %llu\n",
               (unsigned long long)(a.msc + 12), (unsigned long long)b.msc);
        failures++;
    }
    return failures;
}

static int test_paced(client *c, uint32_t window, Pixmap pixmap, GC gc, uint32_t *serial,
                      double nominal_us, const options *opts, int failures)
{
    completion prev;
    if (notify_once(c, window, serial, 0, &prev) != 0) return failures + 100;
    samples intervals = {0};
    samples msc_steps = {0};
    int drops = 0;
    int duplicates = 0;
    int missed_targets = 0;
    int late = 0;
    int copies = 0;
    int flips = 0;
    int skipped = 0;
    double max_interval = 0.0;

    for (int i = 0; i < opts->frames; i++) {
        paint_pixmap(c, pixmap, gc, i);
        uint64_t target = prev.msc + 1;
        if (present_pixmap(c, window, (uint32_t)pixmap, (*serial)++, 0, target, 0, 0) != 0) {
            printf("FAIL: PresentPixmap send failed at frame %d\n", i);
            return failures + 1;
        }
        completion done;
        if (wait_completion(c, KIND_PIXMAP, &done, EVENT_TIMEOUT_MS) != 0) {
            printf("FAIL: no Present completion at frame %d\n", i);
            return failures + 1;
        }
        uint64_t delta = done.msc > prev.msc ? done.msc - prev.msc : 0;
        double us = done.ust > prev.ust ? (double)(done.ust - prev.ust) : 0.0;
        if (delta == 0) duplicates++;
        else if (delta > 1) drops += (int)(delta - 1);
        if (done.msc > target) missed_targets += (int)(done.msc - target);
        if (done.msc < target) {
            printf("FAIL: completion at msc=%llu ahead of target=%llu\n",
                   (unsigned long long)done.msc, (unsigned long long)target);
            failures++;
        }
        if (us > 0.0) {
            sample_add(&intervals, us);
            sample_add(&msc_steps, (double)delta);
            if (us > max_interval) max_interval = us;
            if (us > nominal_us * 1.5) late++;
        }
        if (done.mode == MODE_FLIP) flips++;
        else if (done.mode == MODE_COPY) copies++;
        else if (done.mode == MODE_SKIP) skipped++;
        prev = done;
    }

    qsort(intervals.value, intervals.count, sizeof(double), compare_double);
    qsort(msc_steps.value, msc_steps.count, sizeof(double), compare_double);
    double mean = mean_of(&intervals);
    double p50 = percentile(&intervals, 0.50);
    double p95 = percentile(&intervals, 0.95);
    double fps = mean > 0.0 ? 1000000.0 / mean : 0.0;
    double deviation = nominal_us > 0.0 ? fabs(mean - nominal_us) / nominal_us * 100.0 : 0.0;
    printf("CADENCE paced frames=%d nominal_us=%.1f mean_us=%.1f p50_us=%.1f p95_us=%.1f "
           "max_us=%.1f fps=%.2f deviation_pct=%.2f drops=%d duplicates=%d missed_targets=%d "
           "late=%d copy=%d flip=%d skip=%d\n",
           opts->frames, nominal_us, mean, p50, p95, max_interval, fps, deviation,
           drops, duplicates, missed_targets, late, copies, flips, skipped);
    if (duplicates > 0) {
        printf("FAIL: %d duplicated MSC completions (same frame reported twice)\n", duplicates);
        failures++;
    }
    if (drops > opts->max_drops) {
        printf("FAIL: %d dropped frames (allowed %d)\n", drops, opts->max_drops);
        failures++;
    }
    if (missed_targets > opts->max_drops) {
        printf("FAIL: %d missed target_msc frames (allowed %d)\n", missed_targets, opts->max_drops);
        failures++;
    }
    if (late > opts->max_late) {
        printf("FAIL: %d late intervals (>1.5x nominal %0.1fus, allowed %d)\n", late, nominal_us, opts->max_late);
        failures++;
    }
    if (deviation > opts->tolerance_pct) {
        printf("FAIL: mean cadence %.1fus deviates %.2f%% from nominal %.1fus (tolerance %.2f%%)\n",
               mean, deviation, nominal_us, opts->tolerance_pct);
        failures++;
    }
    return failures;
}

static int test_scheduled(client *c, uint32_t window, Pixmap pixmap, GC gc, uint32_t *serial,
                          int failures)
{
    completion now;
    if (notify_once(c, window, serial, 0, &now) != 0) return failures + 100;
    uint64_t target = now.msc + 6;
    paint_pixmap(c, pixmap, gc, 101);
    if (present_pixmap(c, window, (uint32_t)pixmap, (*serial)++, 0, target, 0, 0) != 0) {
        printf("FAIL: scheduled PresentPixmap send failed\n");
        return failures + 1;
    }
    completion done;
    if (wait_completion(c, KIND_PIXMAP, &done, EVENT_TIMEOUT_MS) != 0) {
        printf("FAIL: scheduled PresentPixmap produced no completion\n");
        return failures + 1;
    }
    printf("CADENCE scheduled target_msc=%llu landed_msc=%llu mode=%u\n",
           (unsigned long long)target, (unsigned long long)done.msc, (unsigned)done.mode);
    if (done.msc != target) {
        printf("FAIL: scheduled present landed at msc=%llu, wanted %llu\n",
               (unsigned long long)done.msc, (unsigned long long)target);
        failures++;
    }
    return failures;
}

static int test_divisor(client *c, uint32_t window, Pixmap pixmap, GC gc, uint32_t *serial,
                        int failures)
{
    completion prev;
    if (notify_once(c, window, serial, 0, &prev) != 0) return failures + 100;
    int steps = 4;
    int bad = 0;
    int first = 1;
    uint64_t previous = 0;
    for (int i = 0; i < steps; i++) {
        paint_pixmap(c, pixmap, gc, 200 + i);
        if (present_pixmap(c, window, (uint32_t)pixmap, (*serial)++, 0, 0, 2, 0) != 0) {
            printf("FAIL: divisor PresentPixmap send failed\n");
            return failures + 1;
        }
        completion done;
        if (wait_completion(c, KIND_PIXMAP, &done, EVENT_TIMEOUT_MS) != 0) {
            printf("FAIL: divisor PresentPixmap produced no completion\n");
            return failures + 1;
        }
        if (!first) {
            uint64_t step = done.msc > previous ? done.msc - previous : 0;
            if (step < 2 || (step % 2) != 0) bad++;
            printf("CADENCE divisor step_msc=%llu\n", (unsigned long long)step);
        } else {
            first = 0;
        }
        previous = done.msc;
        prev = done;
    }
    (void)prev;
    if (bad > 0) {
        printf("FAIL: divisor=2 produced %d unaligned/short MSC steps\n", bad);
        failures++;
    } else {
        printf("CADENCE divisor ok steps=%d divisor=2\n", steps - 1);
    }
    return failures;
}

static int open_present(client *c)
{
    memset(c, 0, sizeof(*c));
    c->dpy = XOpenDisplay(NULL);
    if (c->dpy == NULL) {
        fprintf(stderr, "cadence-probe: cannot open DISPLAY\n");
        return -1;
    }
    c->fd = ConnectionNumber(c->dpy);
    c->root = DefaultRootWindow(c->dpy);
    int screen = DefaultScreen(c->dpy);
    c->width = DisplayWidth(c->dpy, screen);
    c->height = DisplayHeight(c->dpy, screen);
    int event = 0, error = 0;
    if (!XQueryExtension(c->dpy, "Present", &c->present, &event, &error)) {
        fprintf(stderr, "cadence-probe: the server does not advertise Present\n");
        return -1;
    }
    XSetErrorHandler(on_x_error);
    XSync(c->dpy, False);
    return 0;
}

int main(int argc, char **argv)
{
    options opts;
    if (parse_options(argc, argv, &opts) != 0) return 2;
    client c;
    if (open_present(&c) != 0) return 1;

    Window window = 0;
    Pixmap pixmap = 0;
    GC gc = NULL;
    uint32_t eid = 0;
    if (setup_window(&c, &window, &pixmap, &gc, &eid) != 0) {
        fprintf(stderr, "cadence-probe: could not create the Present window/pixmap\n");
        return 1;
    }

    uint32_t major = 0, minor = 0, caps = 0;
    if (query_present_version(&c, &major, &minor) != 0) {
        fprintf(stderr, "cadence-probe: QueryVersion failed\n");
        return 1;
    }
    printf("CADENCE version=%u.%u screen=%dx%d\n", major, minor, c.width, c.height);
    if (query_capabilities(&c, &caps) != 0) {
        printf("WARN: QueryCapabilities failed (continuing)\n");
    } else {
        printf("CADENCE capabilities=0x%x\n", caps);
    }
    if (major != 1 || minor < 2) {
        printf("FAIL: Present %u.%u is older than the 1.2 cadence surface\n", major, minor);
        return 1;
    }
    if (present_select(&c, eid, (uint32_t)window, MASK_COMPLETE) != 0) {
        fprintf(stderr, "cadence-probe: PresentSelectInput send failed\n");
        return 1;
    }

    int failures = 0;
    uint32_t serial = 1;
    double measured = 0.0;
    failures = test_clock(&c, (uint32_t)window, &serial, &measured, failures);
    if (failures >= 100) return 1;

    double nominal = opts.refresh_hz > 0.0 ? 1000000.0 / opts.refresh_hz : measured;
    printf("CADENCE nominal_us=%.1f source=%s\n", nominal, opts.refresh_hz > 0.0 ? "flag" : "measured");
    if (fabs(measured - nominal) > nominal * (opts.tolerance_pct / 100.0)) {
        printf("FAIL: measured vblank period %.1fus misses nominal %.1fus by more than %.2f%%\n",
               measured, nominal, opts.tolerance_pct);
        failures++;
    }

    failures = test_paced(&c, (uint32_t)window, pixmap, gc, &serial, nominal, &opts, failures);
    failures = test_scheduled(&c, (uint32_t)window, pixmap, gc, &serial, failures);
    failures = test_divisor(&c, (uint32_t)window, pixmap, gc, &serial, failures);

    XFreeGC(c.dpy, gc);
    XFreePixmap(c.dpy, pixmap);
    XDestroyWindow(c.dpy, window);
    XFlush(c.dpy);
    close(c.fd);

    printf("CADENCE RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}
