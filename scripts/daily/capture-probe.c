/* capture-probe — pixel readback assertions and live region sampling.
 *
 *   capture-probe size
 *   capture-probe snapshot --out FILE [--region x,y,w,h]
 *   capture-probe capture
 *   capture-probe watch --duration MS [--region x,y,w,h] [--require-change]
 *                       [--min-nonblack-pct P] [--require-color R,G,B --min-pixels N]
 *   capture-probe wait-color --color R,G,B --min-pixels N [--timeout MS]
 *                            [--region x,y,w,h] [--interval MS]
 *
 * `capture` paints a known four-colour cell pattern with XPutImage, checks
 * XGetImage and MIT-SHM XShmGetImage against the expectation, then repaints
 * and checks that XShmGetImage sees the new frame (the stale-ShmGetImage
 * regression). `watch`/`wait-color` sample the root screen for the video and
 * browser scenarios.
 */

#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

#ifdef HAVE_XSHM
#include <sys/ipc.h>
#include <sys/shm.h>
#include <X11/extensions/XShm.h>
#endif

#include "probe_common.h"
#include "probe_x11.h"

#define CAPTURE_W 256
#define CAPTURE_H 192
#define CAPTURE_X 40
#define CAPTURE_Y 40
#define CAPTURE_TIMEOUT_MS 2000

typedef struct {
    int x;
    int y;
    int w;
    int h;
} region;

static Display *dpy;
static Window root;
static int screen_w;
static int screen_h;

static void parse_region(const char *text, region *out)
{
    if (sscanf(text, "%d,%d,%d,%d", &out->x, &out->y, &out->w, &out->h) != 4) {
        fprintf(stderr, "capture-probe: --region wants x,y,w,h (got '%s')\n", text);
        exit(2);
    }
}

static int clamp_region(region *r)
{
    if (r->x < 0) { r->w += r->x; r->x = 0; }
    if (r->y < 0) { r->h += r->y; r->y = 0; }
    if (r->x + r->w > screen_w) r->w = screen_w - r->x;
    if (r->y + r->h > screen_h) r->h = screen_h - r->y;
    return r->w > 0 && r->h > 0 ? 0 : -1;
}

static void pattern_rgb(int frame, int x, int y, probe_rgb *out)
{
    static const probe_rgb p0[4] = { {255, 0, 0}, {0, 255, 0}, {0, 0, 255}, {255, 255, 0} };
    static const probe_rgb p1[4] = { {0, 255, 255}, {255, 0, 255}, {255, 255, 255}, {0, 0, 0} };
    const probe_rgb *palette = frame == 0 ? p0 : p1;
    int cell_x = x / 32;
    int cell_y = y / 32;
    *out = palette[(cell_x + cell_y + (frame == 0 ? 0 : 1)) & 3];
}

static unsigned long hash_image(XImage *image, int width, int height,
                                long *nonblack, const probe_rgb *want, int tol, long *matched)
{
    unsigned long hash = 1469598103934665603UL;
    long dark = 0;
    long hits = 0;
    for (int y = 0; y < height; y++) {
        for (int x = 0; x < width; x++) {
            probe_rgb got;
            probe_image_pixel(image, x, y, &got);
            hash ^= (unsigned long)got.r;
            hash *= 1099511628211UL;
            hash ^= (unsigned long)got.g;
            hash *= 1099511628211UL;
            hash ^= (unsigned long)got.b;
            hash *= 1099511628211UL;
            if (got.r >= 16 || got.g >= 16 || got.b >= 16) dark++;
            if (want != NULL && probe_close_rgb(got, *want, tol)) hits++;
        }
    }
    if (nonblack != NULL) *nonblack = dark;
    if (matched != NULL) *matched = hits;
    return hash;
}

static int compare_pattern(XImage *image, int frame, int *bad, int *first_x, int *first_y, probe_rgb *first_got)
{
    *bad = 0;
    for (int y = 0; y < image->height; y++) {
        for (int x = 0; x < image->width; x++) {
            probe_rgb got;
            probe_rgb want;
            probe_image_pixel(image, x, y, &got);
            pattern_rgb(frame, x, y, &want);
            if (!probe_close_rgb(got, want, 2)) {
                if (*bad == 0) {
                    *first_x = x;
                    *first_y = y;
                    *first_got = got;
                }
                (*bad)++;
            }
        }
    }
    return *bad == 0 ? 0 : -1;
}

static void put_pattern(Window window, GC gc, int frame)
{
    size_t bytes = (size_t)CAPTURE_W * CAPTURE_H * 4;
    uint8_t *data = calloc(1, bytes);
    if (data == NULL) return;
    for (int y = 0; y < CAPTURE_H; y++) {
        for (int x = 0; x < CAPTURE_W; x++) {
            probe_rgb color;
            pattern_rgb(frame, x, y, &color);
            size_t at = ((size_t)y * CAPTURE_W + x) * 4;
            data[at + 0] = color.b;
            data[at + 1] = color.g;
            data[at + 2] = color.r;
            data[at + 3] = 0xff;
        }
    }
    XImage *image = XCreateImage(dpy, DefaultVisual(dpy, DefaultScreen(dpy)), 24, ZPixmap, 0,
                                 (char *)data, CAPTURE_W, CAPTURE_H, 32, CAPTURE_W * 4);
    if (image == NULL) {
        free(data);
        return;
    }
    XPutImage(dpy, window, gc, image, 0, 0, 0, 0, CAPTURE_W, CAPTURE_H);
    XDestroyImage(image);
    XSync(dpy, False);
}

static int wait_pattern(region *area, int frame)
{
    uint64_t deadline = probe_now_ms() + CAPTURE_TIMEOUT_MS;
    int bad = 0;
    int fx = 0, fy = 0;
    probe_rgb first = {0, 0, 0};
    for (;;) {
        XImage *image = probe_get_image(dpy, root, area->x, area->y, area->w, area->h);
        if (image == NULL) return -1;
        compare_pattern(image, frame, &bad, &fx, &fy, &first);
        XDestroyImage(image);
        if (bad == 0) return 0;
        if (probe_now_ms() >= deadline) {
            fprintf(stderr, "capture-probe: frame %d mismatch at (%d,%d)=rgb(%u,%u,%u) bad=%d\n",
                    frame, area->x + fx, area->y + fy, first.r, first.g, first.b, bad);
            return -1;
        }
        probe_sleep_us(30000);
    }
}

static int cmd_capture(void)
{
    XSetWindowAttributes attrs;
    memset(&attrs, 0, sizeof(attrs));
    attrs.override_redirect = True;
    attrs.background_pixel = 0;
    Window window = XCreateWindow(dpy, root, CAPTURE_X, CAPTURE_Y, CAPTURE_W, CAPTURE_H, 0, CopyFromParent,
                                  InputOutput, CopyFromParent, CWOverrideRedirect | CWBackPixel, &attrs);
    if (window == 0) {
        printf("FAIL: could not create the capture window\n");
        return 1;
    }
    GC gc = XCreateGC(dpy, window, 0, NULL);
    XMapRaised(dpy, window);
    XSync(dpy, False);
    put_pattern(window, gc, 0);
    region area = { CAPTURE_X, CAPTURE_Y, CAPTURE_W, CAPTURE_H };
    int failures = 0;
    if (wait_pattern(&area, 0) != 0) {
        printf("FAIL: XGetImage did not show the PutImage pattern\n");
        failures++;
    } else {
        printf("CAPTURE xgetimage ok %dx%d\n", CAPTURE_W, CAPTURE_H);
    }

#ifdef HAVE_XSHM
    if (!XShmQueryExtension(dpy)) {
        printf("SKIP: MIT-SHM is not advertised by the server\n");
    } else {
        XShmSegmentInfo seg;
        memset(&seg, 0, sizeof(seg));
        XImage *shm_image = XShmCreateImage(dpy, DefaultVisual(dpy, DefaultScreen(dpy)), 24, ZPixmap,
                                            NULL, &seg, CAPTURE_W, CAPTURE_H);
        size_t bytes = (size_t)CAPTURE_W * CAPTURE_H * 4;
        seg.shmid = shmget(IPC_PRIVATE, bytes, IPC_CREAT | 0600);
        if (shm_image == NULL || seg.shmid < 0) {
            printf("FAIL: XShmCreateImage/shmget failed\n");
            failures++;
        } else {
            seg.shmaddr = shmat(seg.shmid, NULL, 0);
            shm_image->data = seg.shmaddr;
            seg.readOnly = False;
            if (seg.shmaddr == (char *)-1 || !XShmAttach(dpy, &seg)) {
                printf("FAIL: XShmAttach failed\n");
                failures++;
            } else {
                XSync(dpy, False);
                int ok = XShmGetImage(dpy, root, shm_image, CAPTURE_X, CAPTURE_Y, AllPlanes);
                int bad = 0, fx = 0, fy = 0;
                probe_rgb first = {0, 0, 0};
                if (!ok) {
                    printf("FAIL: XShmGetImage frame 0 failed\n");
                    failures++;
                } else if (compare_pattern(shm_image, 0, &bad, &fx, &fy, &first) != 0) {
                    printf("FAIL: XShmGetImage frame 0 mismatch at (%d,%d)=rgb(%u,%u,%u) bad=%d\n",
                           CAPTURE_X + fx, CAPTURE_Y + fy, first.r, first.g, first.b, bad);
                    failures++;
                } else {
                    printf("CAPTURE xshmgetimage frame0 ok\n");
                }

                put_pattern(window, gc, 1);
                if (wait_pattern(&area, 1) != 0) {
                    printf("FAIL: XGetImage did not see the second PutImage frame\n");
                    failures++;
                }
                probe_sleep_us(120000);
                bad = 0;
                ok = XShmGetImage(dpy, root, shm_image, CAPTURE_X, CAPTURE_Y, AllPlanes);
                if (!ok) {
                    printf("FAIL: XShmGetImage frame 1 failed\n");
                    failures++;
                } else if (compare_pattern(shm_image, 1, &bad, &fx, &fy, &first) != 0) {
                    printf("FAIL: XShmGetImage returned a stale frame (bad=%d first=(%d,%d) rgb(%u,%u,%u))\n",
                           bad, CAPTURE_X + fx, CAPTURE_Y + fy, first.r, first.g, first.b);
                    failures++;
                } else {
                    printf("CAPTURE xshmgetimage live-frame ok\n");
                }
                XShmDetach(dpy, &seg);
                XSync(dpy, False);
            }
            if (shm_image != NULL) XDestroyImage(shm_image);
            if (seg.shmaddr != NULL && seg.shmaddr != (char *)-1) shmdt(seg.shmaddr);
            if (seg.shmid >= 0) shmctl(seg.shmid, IPC_RMID, NULL);
        }
    }
#else
    printf("SKIP: MIT-SHM capture (compiled without XShm headers)\n");
#endif

    XFreeGC(dpy, gc);
    XDestroyWindow(dpy, window);
    XSync(dpy, False);
    printf("CAPTURE RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}

static int cmd_snapshot(const char *path, region *area)
{
    if (clamp_region(area) != 0) {
        printf("FAIL: empty snapshot region\n");
        return 1;
    }
    XImage *image = probe_get_image(dpy, root, area->x, area->y, area->w, area->h);
    if (image == NULL) {
        printf("FAIL: XGetImage failed for snapshot\n");
        return 1;
    }
    FILE *file = fopen(path, "wb");
    if (file == NULL) {
        perror("capture-probe: fopen snapshot");
        XDestroyImage(image);
        return 1;
    }
    fprintf(file, "P6\n%d %d\n255\n", area->w, area->h);
    for (int y = 0; y < area->h; y++) {
        for (int x = 0; x < area->w; x++) {
            probe_rgb rgb;
            probe_image_pixel(image, x, y, &rgb);
            unsigned char pixel[3] = { rgb.r, rgb.g, rgb.b };
            fwrite(pixel, 1, 3, file);
        }
    }
    fclose(file);
    XDestroyImage(image);
    printf("SNAPSHOT %dx%d+%d+%d -> %s\n", area->w, area->h, area->x, area->y, path);
    return 0;
}

static int cmd_watch(int duration_ms, int interval_ms, region *area, int require_change,
                     double min_nonblack_pct, int want_color, probe_rgb color, int tolerance,
                     long min_pixels)
{
    if (clamp_region(area) != 0) {
        printf("FAIL: empty watch region\n");
        return 1;
    }
    uint64_t start = probe_now_ms();
    uint64_t deadline = start + (uint64_t)duration_ms;
    unsigned long previous_hash = 0;
    int have_prev = 0;
    int samples = 0;
    int changes = 0;
    unsigned long unique_seen = 0;
    unsigned long hashes[64];
    double nonblack_max = 0.0;
    long color_max = -1;
    for (;;) {
        XImage *image = probe_get_image(dpy, root, area->x, area->y, area->w, area->h);
        if (image == NULL) {
            printf("FAIL: XGetImage failed during watch\n");
            return 1;
        }
        long nonblack = 0;
        long matched = 0;
        unsigned long hash = hash_image(image, area->w, area->h, &nonblack,
                                        want_color ? &color : NULL, tolerance, &matched);
        XDestroyImage(image);
        double fraction = (double)nonblack / (double)((long)area->w * area->h);
        if (fraction > nonblack_max) nonblack_max = fraction;
        if (matched > color_max) color_max = matched;
        if (have_prev && hash != previous_hash) changes++;
        previous_hash = hash;
        have_prev = 1;
        int known = 0;
        for (unsigned long index = 0; index < unique_seen; index++) {
            if (hashes[index] == hash) { known = 1; break; }
        }
        if (!known && unique_seen < 64) hashes[unique_seen++] = hash;
        samples++;
        if (probe_now_ms() >= deadline) break;
        probe_sleep_us((uint64_t)(interval_ms > 0 ? interval_ms : 1) * 1000u);
    }
    printf("WATCH samples=%d changes=%d unique=%lu nonblack_max_pct=%.1f color_max=%ld region=%dx%d+%d+%d\n",
           samples, changes, unique_seen, nonblack_max * 100.0, color_max,
           area->w, area->h, area->x, area->y);
    int failures = 0;
    if (require_change && changes == 0) {
        printf("FAIL: sampled region never changed across %d samples\n", samples);
        failures++;
    }
    if (min_nonblack_pct >= 0.0 && nonblack_max * 100.0 < min_nonblack_pct) {
        printf("FAIL: sampled region never reached %.1f%% non-black (max %.1f%%)\n",
               min_nonblack_pct, nonblack_max * 100.0);
        failures++;
    }
    if (want_color && color_max < min_pixels) {
        printf("FAIL: never saw %ld pixels near rgb(%u,%u,%u) (max %ld, tolerance %d)\n",
               min_pixels, color.r, color.g, color.b, color_max, tolerance);
        failures++;
    }
    printf("WATCH RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}

static int cmd_wait_color(int timeout_ms, int interval_ms, region *area, probe_rgb color,
                          int tolerance, long min_pixels)
{
    if (clamp_region(area) != 0) {
        printf("FAIL: empty wait-color region\n");
        return 1;
    }
    uint64_t deadline = probe_now_ms() + (uint64_t)timeout_ms;
    long best = 0;
    for (;;) {
        XImage *image = probe_get_image(dpy, root, area->x, area->y, area->w, area->h);
        if (image == NULL) {
            printf("FAIL: XGetImage failed during wait-color\n");
            return 1;
        }
        long matched = 0;
        hash_image(image, area->w, area->h, NULL, &color, tolerance, &matched);
        XDestroyImage(image);
        if (matched > best) best = matched;
        if (matched >= min_pixels) {
            printf("WAIT-COLOR ok matched=%ld wanted>=%ld rgb(%u,%u,%u) region=%dx%d+%d+%d\n",
                   matched, min_pixels, color.r, color.g, color.b,
                   area->w, area->h, area->x, area->y);
            return 0;
        }
        if (probe_now_ms() >= deadline) break;
        probe_sleep_us((uint64_t)(interval_ms > 0 ? interval_ms : 1) * 1000u);
    }
    printf("FAIL: never saw %ld pixels near rgb(%u,%u,%u) within %dms (best %ld, tolerance %d)\n",
           min_pixels, color.r, color.g, color.b, timeout_ms, best, tolerance);
    return 1;
}

static void usage(void)
{
    printf("usage: capture-probe size\n"
           "       capture-probe snapshot --out FILE [--region x,y,w,h]\n"
           "       capture-probe capture\n"
           "       capture-probe watch [--duration MS] [--interval MS] [--region x,y,w,h]\n"
           "                           [--require-change] [--min-nonblack-pct P]\n"
           "                           [--require-color R,G,B --min-pixels N] [--tolerance T]\n"
           "       capture-probe wait-color --color R,G,B --min-pixels N [--timeout MS]\n"
           "                           [--interval MS] [--region x,y,w,h] [--tolerance T]\n");
}

int main(int argc, char **argv)
{
    if (argc < 2) {
        usage();
        return 2;
    }
    const char *command = argv[1];
    dpy = XOpenDisplay(NULL);
    if (dpy == NULL) {
        fprintf(stderr, "capture-probe: cannot open DISPLAY\n");
        return 1;
    }
    int screen = DefaultScreen(dpy);
    root = RootWindow(dpy, screen);
    screen_w = DisplayWidth(dpy, screen);
    screen_h = DisplayHeight(dpy, screen);
    if (strcmp(command, "size") == 0) {
        printf("SIZE %dx%d\n", screen_w, screen_h);
        XCloseDisplay(dpy);
        return 0;
    }
    if (strcmp(command, "capture") == 0) {
        int status = cmd_capture();
        XCloseDisplay(dpy);
        return status;
    }

    region area = { 0, 0, screen_w, screen_h };
    const char *out = NULL;
    int duration = 2000;
    int interval = 100;
    int timeout = 10000;
    int require_change = 0;
    double min_nonblack = -1.0;
    int want_color = 0;
    probe_rgb color = {0, 0, 0};
    int tolerance = 4;
    long min_pixels = 0;
    for (int i = 2; i < argc; i++) {
        if (strcmp(argv[i], "--region") == 0 && i + 1 < argc) parse_region(argv[++i], &area);
        else if (strcmp(argv[i], "--out") == 0 && i + 1 < argc) out = argv[++i];
        else if (strcmp(argv[i], "--duration") == 0 && i + 1 < argc) duration = atoi(argv[++i]);
        else if (strcmp(argv[i], "--interval") == 0 && i + 1 < argc) interval = atoi(argv[++i]);
        else if (strcmp(argv[i], "--timeout") == 0 && i + 1 < argc) timeout = atoi(argv[++i]);
        else if (strcmp(argv[i], "--tolerance") == 0 && i + 1 < argc) tolerance = atoi(argv[++i]);
        else if (strcmp(argv[i], "--require-change") == 0) require_change = 1;
        else if (strcmp(argv[i], "--min-nonblack-pct") == 0 && i + 1 < argc) min_nonblack = atof(argv[++i]);
        else if (strcmp(argv[i], "--min-pixels") == 0 && i + 1 < argc) min_pixels = atol(argv[++i]);
        else if (strcmp(argv[i], "--color") == 0 && i + 1 < argc) {
            if (sscanf(argv[++i], "%hhu,%hhu,%hhu", &color.r, &color.g, &color.b) != 3) {
                fprintf(stderr, "capture-probe: --color wants R,G,B\n");
                XCloseDisplay(dpy);
                return 2;
            }
            want_color = 1;
        } else if (strcmp(argv[i], "--require-color") == 0 && i + 1 < argc) {
            if (sscanf(argv[++i], "%hhu,%hhu,%hhu", &color.r, &color.g, &color.b) != 3) {
                fprintf(stderr, "capture-probe: --require-color wants R,G,B\n");
                XCloseDisplay(dpy);
                return 2;
            }
            want_color = 1;
        } else if (strcmp(argv[i], "-h") == 0 || strcmp(argv[i], "--help") == 0) {
            usage();
            XCloseDisplay(dpy);
            return 0;
        } else {
            fprintf(stderr, "capture-probe: unknown argument: %s\n", argv[i]);
            XCloseDisplay(dpy);
            return 2;
        }
    }
    int status = 1;
    if (strcmp(command, "snapshot") == 0) {
        if (out == NULL) {
            fprintf(stderr, "capture-probe: snapshot needs --out FILE\n");
            XCloseDisplay(dpy);
            return 2;
        }
        status = cmd_snapshot(out, &area);
    } else if (strcmp(command, "watch") == 0) {
        status = cmd_watch(duration, interval, &area, require_change, min_nonblack,
                           want_color, color, tolerance, min_pixels);
    } else if (strcmp(command, "wait-color") == 0) {
        if (!want_color || min_pixels <= 0) {
            fprintf(stderr, "capture-probe: wait-color needs --color R,G,B and --min-pixels N\n");
            XCloseDisplay(dpy);
            return 2;
        }
        status = cmd_wait_color(timeout, interval, &area, color, tolerance, min_pixels);
    } else {
        fprintf(stderr, "capture-probe: unknown command: %s\n", command);
        usage();
        XCloseDisplay(dpy);
        return 2;
    }
    XCloseDisplay(dpy);
    return status;
}
