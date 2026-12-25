/* cursor-probe — moving the pointer and changing the cursor shape must not
 * leave old cursor ink behind in the captured screen.
 *
 * A control connection drives windows, cursor shape and pointer warps; a
 * second connection reads the root window with XGetImage. Raw XFIXES
 * hide/show requests go on the control connection, so the probe never mixes
 * raw requests with Xlib reply waits on the same connection.
 *
 * If captured pixels show no cursor at the pointer position, the cursor is on
 * a hardware/proxied plane invisible to GetImage and the probe exits 77 (SKIP).
 */

#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/cursorfont.h>

#include "probe_common.h"
#include "probe_x11.h"

#define XFIXES_HIDE_CURSOR 29
#define XFIXES_SHOW_CURSOR 30
#define PAD 48
#define SETTLE_MS 140
#define TIMEOUT_MS 2000

static Display *dpy;
static Display *view;
static Display *fixes;
static Window root;
static Window backdrop;
static int screen_w;
static int screen_h;
static int xfixes_major;
static int control_fd;

static probe_rgb background = { 20, 30, 40 };

static int send_xfixes_minor(int minor)
{
    probe_request q;
    probe_req_begin(&q, xfixes_major, minor);
    probe_put32(&q, (uint32_t)backdrop);
    return probe_send_request(control_fd, &q);
}

static void set_cursor_visible(int visible)
{
    XFlush(dpy);
    send_xfixes_minor(visible ? XFIXES_SHOW_CURSOR : XFIXES_HIDE_CURSOR);
}

static void warp_to(int x, int y)
{
    XWarpPointer(dpy, None, root, 0, 0, 0, 0, x, y);
    XFlush(dpy);
}

static int count_ink(int center_x, int center_y, int *first_x, int *first_y)
{
    int x = center_x - PAD;
    int y = center_y - PAD;
    int width = PAD * 2;
    int height = PAD * 2;
    if (x < 0) { width += x; x = 0; }
    if (y < 0) { height += y; y = 0; }
    if (x + width > screen_w) width = screen_w - x;
    if (y + height > screen_h) height = screen_h - y;
    if (width <= 0 || height <= 0) return 0;
    XImage *image = probe_get_image(view, root, x, y, width, height);
    if (image == NULL) return -1;
    int ink = 0;
    for (int row = 0; row < height; row++) {
        for (int column = 0; column < width; column++) {
            probe_rgb got;
            probe_image_pixel(image, column, row, &got);
            if (!probe_close_rgb(got, background, 6)) {
                if (ink == 0) {
                    *first_x = x + column;
                    *first_y = y + row;
                }
                ink++;
            }
        }
    }
    XDestroyImage(image);
    return ink;
}

static int wait_clean(int center_x, int center_y)
{
    uint64_t deadline = probe_now_ms() + TIMEOUT_MS;
    int first_x = 0, first_y = 0;
    for (;;) {
        int ink = count_ink(center_x, center_y, &first_x, &first_y);
        if (ink == 0) return 0;
        if (probe_now_ms() >= deadline) {
            fprintf(stderr, "cursor-probe: %d stale cursor pixel(s) near (%d,%d), first (%d,%d)\n",
                    ink, center_x, center_y, first_x, first_y);
            return ink;
        }
        probe_sleep_us(30000);
    }
}

static int wait_ink(int center_x, int center_y)
{
    uint64_t deadline = probe_now_ms() + TIMEOUT_MS;
    int first_x = 0, first_y = 0;
    for (;;) {
        int ink = count_ink(center_x, center_y, &first_x, &first_y);
        if (ink > 0) return ink;
        if (probe_now_ms() >= deadline) return 0;
        probe_sleep_us(30000);
    }
}

int main(int argc, char **argv)
{
    (void)argc;
    (void)argv;
    dpy = XOpenDisplay(NULL);
    if (dpy == NULL) {
        fprintf(stderr, "cursor-probe: cannot open DISPLAY\n");
        return 1;
    }
    int screen = DefaultScreen(dpy);
    root = RootWindow(dpy, screen);
    screen_w = DisplayWidth(dpy, screen);
    screen_h = DisplayHeight(dpy, screen);
    int event = 0, error = 0;
    if (!XQueryExtension(dpy, "XFIXES", &xfixes_major, &event, &error)) {
        fprintf(stderr, "cursor-probe: the server does not advertise XFIXES\n");
        return 1;
    }
    XSync(dpy, False);

    view = XOpenDisplay(NULL);
    if (view == NULL) {
        fprintf(stderr, "cursor-probe: cannot open the readback display\n");
        return 1;
    }
    fixes = XOpenDisplay(NULL);
    if (fixes == NULL) {
        fprintf(stderr, "cursor-probe: cannot open the fixes display\n");
        return 1;
    }
    control_fd = ConnectionNumber(fixes);

    XSetWindowAttributes attrs;
    memset(&attrs, 0, sizeof(attrs));
    attrs.override_redirect = True;
    attrs.background_pixel = 0x141e28;
    backdrop = XCreateWindow(dpy, root, 0, 0, (unsigned)screen_w, (unsigned)screen_h, 0, CopyFromParent,
                             InputOutput, CopyFromParent, CWOverrideRedirect | CWBackPixel, &attrs);
    XMapRaised(dpy, backdrop);
    XFlush(dpy);
    probe_sleep_us(180000);

    set_cursor_visible(1);
    int ax = screen_w / 4;
    int ay = screen_h / 4;
    int bx = (screen_w * 3) / 4;
    int by = (screen_h * 3) / 4;
    warp_to(ax, ay);
    probe_sleep_us(SETTLE_MS * 1000u);
    int ink_a = wait_ink(ax, ay);
    if (ink_a <= 0) {
        printf("SKIP: cursor ink is not present in captured pixels (hardware/proxied cursor plane)\n");
        XDestroyWindow(dpy, backdrop);
        XFlush(dpy);
        XCloseDisplay(view);
        close(ConnectionNumber(fixes));
        return 77;
    }
    printf("CURSOR visible ink=%d at (%d,%d)\n", ink_a, ax, ay);

    int failures = 0;
    warp_to(bx, by);
    probe_sleep_us(SETTLE_MS * 1000u);
    if (wait_ink(bx, by) <= 0) {
        printf("FAIL: cursor did not appear at (%d,%d)\n", bx, by);
        failures++;
    }
    if (wait_clean(ax, ay) != 0) {
        printf("FAIL: cursor trail left at the old position (%d,%d)\n", ax, ay);
        failures++;
    } else {
        printf("CURSOR move ok old=(%d,%d) new=(%d,%d)\n", ax, ay, bx, by);
    }

    Cursor text_cursor = XCreateFontCursor(dpy, XC_xterm);
    XDefineCursor(dpy, backdrop, text_cursor);
    XFlush(dpy);
    int cx = screen_w / 2;
    int cy = screen_h / 5;
    warp_to(cx, cy);
    probe_sleep_us(SETTLE_MS * 1000u);
    if (wait_ink(cx, cy) <= 0) {
        printf("FAIL: changed cursor did not appear at (%d,%d)\n", cx, cy);
        failures++;
    }
    if (wait_clean(bx, by) != 0) {
        printf("FAIL: cursor shape change left old ink at (%d,%d)\n", bx, by);
        failures++;
    } else {
        printf("CURSOR shape-change ok old=(%d,%d) new=(%d,%d)\n", bx, by, cx, cy);
    }

    XUndefineCursor(dpy, backdrop);
    XFreeCursor(dpy, text_cursor);
    XFlush(dpy);
    warp_to(ax, ay);
    probe_sleep_us(SETTLE_MS * 1000u);
    if (wait_clean(cx, cy) != 0) {
        printf("FAIL: moving back left trail at (%d,%d)\n", cx, cy);
        failures++;
    }

    XDestroyWindow(dpy, backdrop);
    XFlush(dpy);
    XCloseDisplay(view);
    close(ConnectionNumber(fixes));
    printf("CURSOR RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}
