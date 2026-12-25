/* update-probe — damage events and repaint correctness on window move, resize
 * and unmap.
 *
 * A fullscreen backdrop window gives every test pixel a known colour. The test
 * window is painted a second colour and then moved, resized and unmapped. Any
 * pixel that still shows the old colour after the server should have repaired
 * it is reported with its coordinate and value.
 */

#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

#include "probe_common.h"

#define DAMAGE_CREATE 1
#define XFIXES_HIDE_CURSOR 29
#define XFIXES_SHOW_CURSOR 30
#define COLOR_TOLERANCE 3
#define SETTLE_TIMEOUT_MS 2000

typedef struct {
    unsigned char r;
    unsigned char g;
    unsigned char b;
} rgb;

typedef struct {
    int bad;
    int first_x;
    int first_y;
    rgb first;
} mismatch;

static Display *dpy;
static Display *fixes;
static int xfixes_major;
static Window root;
static int screen_w;
static int screen_h;

static int shift_of(unsigned long mask)
{
    int shift = 0;
    while (mask != 0 && (mask & 1u) == 0) {
        mask >>= 1;
        shift++;
    }
    return shift;
}

static void image_pixel(XImage *image, int x, int y, rgb *out)
{
    uint32_t value = 0;
    if (image->bits_per_pixel == 32 && image->byte_order == LSBFirst) {
        const uint8_t *row = (const uint8_t *)image->data + (size_t)y * (size_t)image->bytes_per_line;
        value = probe_rd32(row + (size_t)x * 4);
    } else {
        value = (uint32_t)XGetPixel(image, x, y);
    }
    out->r = (unsigned char)(((unsigned long)value & image->red_mask) >> shift_of(image->red_mask));
    out->g = (unsigned char)(((unsigned long)value & image->green_mask) >> shift_of(image->green_mask));
    out->b = (unsigned char)(((unsigned long)value & image->blue_mask) >> shift_of(image->blue_mask));
}

static int close_rgb(rgb got, rgb want)
{
    return abs((int)got.r - (int)want.r) <= COLOR_TOLERANCE &&
           abs((int)got.g - (int)want.g) <= COLOR_TOLERANCE &&
           abs((int)got.b - (int)want.b) <= COLOR_TOLERANCE;
}

static mismatch check_rect(int x, int y, int width, int height, rgb want)
{
    mismatch out;
    memset(&out, 0, sizeof(out));
    if (x < 0) { width += x; x = 0; }
    if (y < 0) { height += y; y = 0; }
    if (x + width > screen_w) width = screen_w - x;
    if (y + height > screen_h) height = screen_h - y;
    if (width <= 0 || height <= 0) return out;
    XImage *image = XGetImage(dpy, root, x, y, (unsigned)width, (unsigned)height, AllPlanes, ZPixmap);
    if (image == NULL) {
        out.bad = -1;
        return out;
    }
    for (int row = 0; row < height && out.bad == 0; row++) {
        for (int column = 0; column < width; column++) {
            rgb got;
            image_pixel(image, column, row, &got);
            if (!close_rgb(got, want)) {
                out.first_x = x + column;
                out.first_y = y + row;
                out.first = got;
                out.bad++;
                break;
            }
        }
    }
    XDestroyImage(image);
    return out;
}

static int wait_rect(int x, int y, int width, int height, rgb want, int timeout_ms, mismatch *last)
{
    uint64_t deadline = probe_now_ms() + (uint64_t)timeout_ms;
    for (;;) {
        mismatch got = check_rect(x, y, width, height, want);
        if (last != NULL) *last = got;
        if (got.bad == 0) return 0;
        if (probe_now_ms() >= deadline) {
            fprintf(stderr, "update-probe: %d stale pixel(s) in %dx%d+%d+%d, first (%d,%d)=rgb(%u,%u,%u)\n",
                    got.bad, width, height, x, y, got.first_x, got.first_y,
                    got.first.r, got.first.g, got.first.b);
            return -1;
        }
        probe_sleep_us(40000);
    }
}

static Window make_window(int x, int y, int width, int height, unsigned long pixel)
{
    XSetWindowAttributes attrs;
    memset(&attrs, 0, sizeof(attrs));
    attrs.override_redirect = True;
    attrs.background_pixel = pixel;
    return XCreateWindow(dpy, root, x, y, (unsigned)width, (unsigned)height, 0, CopyFromParent,
                         InputOutput, CopyFromParent, CWOverrideRedirect | CWBackPixel, &attrs);
}

static void fill_window(Window window, unsigned long pixel)
{
    XWindowAttributes attrs;
    if (!XGetWindowAttributes(dpy, window, &attrs)) return;
    GC gc = XCreateGC(dpy, window, 0, NULL);
    XSetForeground(dpy, gc, pixel);
    XFillRectangle(dpy, window, gc, 0, 0, (unsigned)attrs.width, (unsigned)attrs.height);
    XFreeGC(dpy, gc);
    XSync(dpy, False);
}

static int test_repaint(int failures)
{
    rgb backdrop = { 10, 40, 90 };
    rgb red = { 220, 20, 20 };
    rgb green = { 20, 200, 30 };
    unsigned long pixel_backdrop = 0x0a285a;
    unsigned long pixel_red = 0xdc1414;
    unsigned long pixel_green = 0x14c81e;
    mismatch last;

    Window bg = make_window(0, 0, screen_w, screen_h, pixel_backdrop);
    if (bg == 0) return failures + 1;
    XMapRaised(dpy, bg);
    XSync(dpy, False);
    if (wait_rect(0, 0, screen_w, screen_h, backdrop, SETTLE_TIMEOUT_MS, &last) != 0) {
        printf("FAIL: fullscreen backdrop never painted (bad=%d)\n", last.bad);
        return failures + 1;
    }

    int ww = screen_w / 6;
    int wh = screen_h / 6;
    if (ww < 60) ww = 60;
    if (wh < 60) wh = 60;
    int x1 = screen_w / 10;
    int y1 = screen_h / 10;
    int x2 = screen_w / 2;
    int y2 = screen_h / 2;
    Window window = make_window(x1, y1, ww, wh, pixel_red);
    if (window == 0) return failures + 1;
    XMapRaised(dpy, window);
    fill_window(window, pixel_red);
    if (wait_rect(x1, y1, ww, wh, red, SETTLE_TIMEOUT_MS, &last) != 0) {
        printf("FAIL: window did not paint red at %dx%d+%d+%d (bad=%d)\n", ww, wh, x1, y1, last.bad);
        failures++;
    } else {
        printf("UPDATE map ok at %dx%d+%d+%d\n", ww, wh, x1, y1);
    }

    XMoveWindow(dpy, window, x2, y2);
    XSync(dpy, False);
    if (wait_rect(x1, y1, ww, wh, backdrop, SETTLE_TIMEOUT_MS, &last) != 0) {
        printf("FAIL: stale pixels left at the old window position after move (bad=%d)\n", last.bad);
        failures++;
    } else if (wait_rect(x2, y2, ww, wh, red, SETTLE_TIMEOUT_MS, &last) != 0) {
        printf("FAIL: moved window did not paint red at %dx%d+%d+%d (bad=%d)\n", ww, wh, x2, y2, last.bad);
        failures++;
    } else {
        printf("UPDATE move ok old=(%d,%d) new=(%d,%d)\n", x1, y1, x2, y2);
    }

    int ww2 = ww + 60;
    int wh2 = wh + 40;
    if (x2 + ww2 > screen_w) ww2 = screen_w - x2;
    if (y2 + wh2 > screen_h) wh2 = screen_h - y2;
    if (ww2 > ww && wh2 > wh) {
        XResizeWindow(dpy, window, (unsigned)ww2, (unsigned)wh2);
        XSync(dpy, False);
        fill_window(window, pixel_green);
        if (wait_rect(x2, y2, ww2, wh2, green, SETTLE_TIMEOUT_MS, &last) != 0) {
            printf("FAIL: grown window did not paint green (bad=%d)\n", last.bad);
            failures++;
        } else {
            printf("UPDATE grow ok %dx%d\n", ww2, wh2);
        }
        XResizeWindow(dpy, window, (unsigned)ww, (unsigned)wh);
        XSync(dpy, False);
        fill_window(window, pixel_red);
        int bad_trail = 0;
        if (ww2 > ww && wait_rect(x2 + ww, y2, ww2 - ww, wh2, backdrop, SETTLE_TIMEOUT_MS, &last) != 0) {
            printf("FAIL: trailing right strip after shrink has stale pixels (bad=%d)\n", last.bad);
            bad_trail++;
        }
        if (wh2 > wh && wait_rect(x2, y2 + wh, ww, wh2 - wh, backdrop, SETTLE_TIMEOUT_MS, &last) != 0) {
            printf("FAIL: trailing bottom strip after shrink has stale pixels (bad=%d)\n", last.bad);
            bad_trail++;
        }
        if (bad_trail != 0) {
            failures += bad_trail;
        } else if (wait_rect(x2, y2, ww, wh, red, SETTLE_TIMEOUT_MS, &last) != 0) {
            printf("FAIL: shrunk window did not repaint red (bad=%d)\n", last.bad);
            failures++;
        } else {
            printf("UPDATE shrink ok restored trailing strips\n");
        }
    }

    XUnmapWindow(dpy, window);
    XSync(dpy, False);
    if (wait_rect(x2, y2, ww, wh, backdrop, SETTLE_TIMEOUT_MS, &last) != 0) {
        printf("FAIL: stale pixels left after unmap (bad=%d)\n", last.bad);
        failures++;
    } else {
        printf("UPDATE unmap ok\n");
    }

    XDestroyWindow(dpy, window);
    XDestroyWindow(dpy, bg);
    XSync(dpy, False);
    return failures;
}

static int test_damage(int failures)
{
    int event_base = 0, error_base = 0;
    int damage_major = 0;
    if (!XQueryExtension(dpy, "DAMAGE", &damage_major, &event_base, &error_base)) {
        printf("FAIL: the server does not advertise DAMAGE\n");
        return failures + 1;
    }
    Window window = make_window(120, 120, 320, 240, 0x101010);
    if (window == 0) return failures + 1;
    XMapRaised(dpy, window);
    fill_window(window, 0x101010);

    uint32_t damage_id = (uint32_t)XAllocID(dpy);
    probe_request q;
    probe_req_begin(&q, damage_major, DAMAGE_CREATE);
    probe_put32(&q, damage_id);
    probe_put32(&q, (uint32_t)window);
    q.b[q.n++] = 0;
    q.b[q.n++] = 0;
    q.b[q.n++] = 0;
    q.b[q.n++] = 0;
    XSync(dpy, False);
    if (probe_send_request(ConnectionNumber(dpy), &q) != 0) {
        printf("FAIL: could not send DamageCreate\n");
        return failures + 1;
    }

    GC gc = XCreateGC(dpy, window, 0, NULL);
    XSetForeground(dpy, gc, 0x2050c0);
    XFillRectangle(dpy, window, gc, 20, 20, 80, 50);
    XFreeGC(dpy, gc);
    XFlush(dpy);

    uint64_t deadline = probe_now_ms() + 2000;
    int got = 0;
    while (probe_now_ms() < deadline && got == 0) {
        uint64_t now = probe_now_ms();
        int remaining = (int)(deadline > now ? deadline - now : 0);
        size_t length = 0;
        uint8_t *packet = probe_read_packet(ConnectionNumber(dpy), remaining, &length);
        if (packet == NULL) break;
        if (packet[0] == 0) {
            fprintf(stderr, "update-probe: server error %d seq=%u\n", packet[1], probe_rd16(packet + 2));
            free(packet);
            break;
        }
        if (packet[0] == (uint8_t)event_base && length >= 32) {
            uint32_t draw = probe_rd32(packet + 4);
            uint32_t did = probe_rd32(packet + 8);
            int16_t ax = probe_rdi16(packet + 16);
            int16_t ay = probe_rdi16(packet + 18);
            uint16_t aw = probe_rd16(packet + 20);
            uint16_t ah = probe_rd16(packet + 22);
            printf("UPDATE damage-notify drawable=0x%x id=0x%x area=%dx%d+%d+%d level=%u\n",
                   draw, did, aw, ah, ax, ay, (unsigned)packet[1]);
            if (draw != (uint32_t)window || did != damage_id) {
                printf("FAIL: DamageNotify named drawable=0x%x id=0x%x\n", draw, did);
                failures++;
            } else if (aw == 0 || ah == 0) {
                printf("FAIL: DamageNotify area is empty\n");
                failures++;
            } else if (ax >= 20 + 80 || ay >= 20 + 50 || ax + (int16_t)aw <= 20 || ay + (int16_t)ah <= 20) {
                printf("FAIL: DamageNotify area does not overlap the drawn rectangle\n");
                failures++;
            }
            got = 1;
        }
        free(packet);
    }
    if (got == 0) {
        printf("FAIL: no DamageNotify arrived for a window draw\n");
        failures++;
    } else {
        printf("UPDATE damage-notify ok\n");
    }
    XDestroyWindow(dpy, window);
    XFlush(dpy);
    return failures;
}

static void set_cursor_visible(int visible)
{
    if (fixes == NULL) return;
    probe_request q;
    probe_req_begin(&q, xfixes_major, visible ? XFIXES_SHOW_CURSOR : XFIXES_HIDE_CURSOR);
    probe_put32(&q, (uint32_t)root);
    probe_send_request(ConnectionNumber(fixes), &q);
}

int main(int argc, char **argv)
{
    (void)argc;
    (void)argv;
    dpy = XOpenDisplay(NULL);
    if (dpy == NULL) {
        fprintf(stderr, "update-probe: cannot open DISPLAY\n");
        return 1;
    }
    int xi_event = 0, xi_error = 0;
    fixes = XOpenDisplay(NULL);
    if (fixes != NULL && !XQueryExtension(fixes, "XFIXES", &xfixes_major, &xi_event, &xi_error)) {
        XCloseDisplay(fixes);
        fixes = NULL;
    }
    int screen = DefaultScreen(dpy);
    root = RootWindow(dpy, screen);
    screen_w = DisplayWidth(dpy, screen);
    screen_h = DisplayHeight(dpy, screen);
    printf("UPDATE screen=%dx%d\n", screen_w, screen_h);
    set_cursor_visible(0);

    int failures = 0;
    failures = test_repaint(failures);
    failures = test_damage(failures);
    set_cursor_visible(1);
    if (fixes != NULL) close(ConnectionNumber(fixes));
    XFlush(dpy);
    close(ConnectionNumber(dpy));
    printf("UPDATE RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}
