/* alpha-probe — a depth-32 window blends its premultiplied alpha over the
 * backdrop, while a depth-24 window replaces it opaquely.
 */

#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

#include "probe_common.h"
#include "probe_x11.h"

#define WIN_W 200
#define WIN_H 160
#define WIN_X 100
#define WIN_Y 100
#define TIMEOUT_MS 2000

static Display *dpy;
static Window root;
static int screen_w;
static int screen_h;

static void put_solid(Window window, GC gc, Visual *visual, int depth,
                      unsigned char b, unsigned char g, unsigned char r, unsigned char a)
{
    size_t bytes = (size_t)WIN_W * WIN_H * 4;
    uint8_t *data = malloc(bytes);
    if (data == NULL) return;
    for (size_t index = 0; index < (size_t)WIN_W * WIN_H; index++) {
        data[index * 4 + 0] = b;
        data[index * 4 + 1] = g;
        data[index * 4 + 2] = r;
        data[index * 4 + 3] = a;
    }
    XImage *image = XCreateImage(dpy, visual, depth, ZPixmap, 0, (char *)data,
                                 WIN_W, WIN_H, 32, WIN_W * 4);
    if (image == NULL) {
        free(data);
        return;
    }
    XPutImage(dpy, window, gc, image, 0, 0, 0, 0, WIN_W, WIN_H);
    XDestroyImage(image);
    XSync(dpy, False);
}

static int wait_pixel(probe_rgb want, probe_rgb *got_out)
{
    uint64_t deadline = probe_now_ms() + TIMEOUT_MS;
    for (;;) {
        XImage *image = probe_get_image(dpy, root, WIN_X, WIN_Y, WIN_W, WIN_H);
        if (image == NULL) return -1;
        probe_rgb got;
        probe_image_pixel(image, WIN_W / 2, WIN_H / 2, &got);
        XDestroyImage(image);
        if (got_out != NULL) *got_out = got;
        if (probe_close_rgb(got, want, 6)) return 0;
        if (probe_now_ms() >= deadline) return -1;
        probe_sleep_us(30000);
    }
}

int main(int argc, char **argv)
{
    (void)argc;
    (void)argv;
    dpy = XOpenDisplay(NULL);
    if (dpy == NULL) {
        fprintf(stderr, "alpha-probe: cannot open DISPLAY\n");
        return 1;
    }
    int screen = DefaultScreen(dpy);
    root = RootWindow(dpy, screen);
    screen_w = DisplayWidth(dpy, screen);
    screen_h = DisplayHeight(dpy, screen);

    XVisualInfo template;
    memset(&template, 0, sizeof(template));
    template.depth = 32;
    int count = 0;
    XVisualInfo *info = XGetVisualInfo(dpy, VisualDepthMask, &template, &count);
    if (info == NULL || count == 0) {
        printf("SKIP: the screen has no depth-32 visual\n");
        XCloseDisplay(dpy);
        return 77;
    }
    Visual *argb_visual = info[0].visual;
    Colormap cmap = XCreateColormap(dpy, root, argb_visual, AllocNone);
    XFree(info);

    XSetWindowAttributes bg_attrs;
    memset(&bg_attrs, 0, sizeof(bg_attrs));
    bg_attrs.override_redirect = True;
    bg_attrs.background_pixel = 0x0000ff;
    Window bg = XCreateWindow(dpy, root, 0, 0, (unsigned)screen_w, (unsigned)screen_h, 0, CopyFromParent,
                              InputOutput, CopyFromParent, CWOverrideRedirect | CWBackPixel, &bg_attrs);
    XMapRaised(dpy, bg);

    XSetWindowAttributes fg_attrs;
    memset(&fg_attrs, 0, sizeof(fg_attrs));
    fg_attrs.override_redirect = True;
    fg_attrs.background_pixmap = None;
    fg_attrs.colormap = cmap;
    fg_attrs.border_pixel = 0;
    Window window = XCreateWindow(dpy, root, WIN_X, WIN_Y, WIN_W, WIN_H, 0, 32, InputOutput,
                                  argb_visual, CWOverrideRedirect | CWBackPixmap | CWColormap | CWBorderPixel, &fg_attrs);
    GC gc = XCreateGC(dpy, window, 0, NULL);
    XMapRaised(dpy, window);
    XSync(dpy, False);

    int failures = 0;
    /* Premultiplied 50% red (B=0,G=0,R=128,A=128) over blue (0,0,255)
     * gives R=128, G=0, B=127 under the compositor's over blend. */
    put_solid(window, gc, argb_visual, 32, 0, 0, 128, 128);
    probe_rgb got = {0, 0, 0};
    probe_rgb want = { 128, 0, 127 };
    if (wait_pixel(want, &got) != 0) {
        printf("FAIL: depth-32 window blend rgb(%u,%u,%u), wanted rgb(%u,%u,%u)\n",
               got.r, got.g, got.b, want.r, want.g, want.b);
        failures++;
    } else {
        printf("ALPHA depth32-blend ok rgb(%u,%u,%u)\n", got.r, got.g, got.b);
    }

    /* Fully opaque red must replace the backdrop. */
    put_solid(window, gc, argb_visual, 32, 0, 0, 255, 255);
    want.r = 255; want.g = 0; want.b = 0;
    if (wait_pixel(want, &got) != 0) {
        printf("FAIL: opaque depth-32 window rgb(%u,%u,%u), wanted red\n", got.r, got.g, got.b);
        failures++;
    } else {
        printf("ALPHA depth32-opaque ok\n");
    }

    /* A depth-24 window ignores its alpha byte and is opaque. */
    XSetWindowAttributes xrgb_attrs;
    memset(&xrgb_attrs, 0, sizeof(xrgb_attrs));
    xrgb_attrs.override_redirect = True;
    xrgb_attrs.background_pixmap = None;
    Window xrgb = XCreateWindow(dpy, root, WIN_X, WIN_Y, WIN_W, WIN_H, 0, 24, InputOutput,
                                CopyFromParent, CWOverrideRedirect | CWBackPixmap, &xrgb_attrs);
    GC xgc = XCreateGC(dpy, xrgb, 0, NULL);
    XMapRaised(dpy, xrgb);
    XSync(dpy, False);
    put_solid(xrgb, xgc, DefaultVisual(dpy, screen), 24, 0, 128, 0, 128);
    want.r = 0; want.g = 128; want.b = 0;
    if (wait_pixel(want, &got) != 0) {
        printf("FAIL: depth-24 window rgb(%u,%u,%u), wanted opaque rgb(0,128,0)\n",
               got.r, got.g, got.b);
        failures++;
    } else {
        printf("ALPHA depth24-opaque ok\n");
    }

    XFreeGC(dpy, xgc);
    XDestroyWindow(dpy, xrgb);
    XFreeGC(dpy, gc);
    XDestroyWindow(dpy, window);
    XDestroyWindow(dpy, bg);
    XFreeColormap(dpy, cmap);
    XSync(dpy, False);
    XCloseDisplay(dpy);
    printf("ALPHA RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}
