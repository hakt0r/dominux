/* shape-probe — live SHAPE 1.1 checks: bounding holes, input-shape
 * click-through, ShapeMask depth-1 masks, ShapeNotify and None removal.
 *
 *   shape-probe
 *
 * A blue backdrop and a red window above it are composited over the real
 * screen. The red window has a two-rectangle bounding shape and a smaller
 * input shape; XGetImage verifies red only inside the bounding rectangles,
 * XQueryPointer and XTEST clicks verify hit-testing follows the input shape,
 * a 1-bit ShapeMask clips the window to its offset rectangle, and a second
 * connection checks ShapeNotify (including ShapeMask(None) restoring the
 * default rectangle).
 */

#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/shape.h>
#ifdef HAVE_XTEST
#include <X11/extensions/XTest.h>
#endif

#include "probe_common.h"
#include "probe_x11.h"

#define WINDOW_W 200
#define WINDOW_H 160
#define BACKDROP_W 480
#define BACKDROP_H 400
#define BOX 80
#define INPUT_BOX 40

static Display *dpy;
static int failures;

static void check(int ok, const char *what)
{
    printf("%s: %s\n", ok ? "PASS" : "FAIL", what);
    if (!ok) failures++;
}

static const probe_rgb RED = { 255, 0, 0 };
static const probe_rgb BLUE = { 0, 0, 255 };

static void warp_away(void)
{
    XWarpPointer(dpy, None, DefaultRootWindow(dpy), 0, 0, 0, 0, 2, 2);
    XSync(dpy, False);
    probe_sleep_us(100000);
}

static Window pointer_target(Window root, int x, int y)
{
    XWarpPointer(dpy, None, root, 0, 0, 0, 0, x, y);
    XSync(dpy, False);
    probe_sleep_us(80000);
    Window rr, child = 0;
    int rx = 0, ry = 0, wx = 0, wy = 0;
    unsigned mask = 0;
    if (!XQueryPointer(dpy, root, &rr, &child, &rx, &ry, &wx, &wy, &mask)) return 0;
    return child;
}

static XImage *capture_region(Window root, int x, int y)
{
    warp_away();
    XSync(dpy, False);
    probe_sleep_us(150000);
    return probe_get_image(dpy, root, x, y, WINDOW_W, WINDOW_H);
}

static int pixel_is(XImage *image, int x, int y, probe_rgb want)
{
    probe_rgb got;
    probe_image_pixel(image, x, y, &got);
    return probe_close_rgb(got, want, 8);
}

static void count_pixels(XImage *image, long *red, long *blue, long *other)
{
    long r = 0, b = 0, o = 0;
    for (int y = 0; y < image->height; y++) {
        for (int x = 0; x < image->width; x++) {
            if (pixel_is(image, x, y, RED)) r++;
            else if (pixel_is(image, x, y, BLUE)) b++;
            else o++;
        }
    }
    *red = r;
    *blue = b;
    *other = o;
}

static void check_bounding_pixels(Window root, int origin_x, int origin_y)
{
    XImage *image = capture_region(root, origin_x, origin_y);
    check(image != NULL, "XGetImage captures the shaped window region");
    if (image == NULL) return;
    long red = 0, blue = 0, other = 0;
    count_pixels(image, &red, &blue, &other);
    printf("info: pixels red=%ld blue=%ld other=%ld\n", red, blue, other);
    check(red == 2L * BOX * BOX && blue == (long)WINDOW_W * WINDOW_H - 2L * BOX * BOX && other == 0,
          "only the two bounding rectangles render red over the blue backdrop");
    static const struct { int x, y, red; } points[] = {
        { 10, 10, 1 }, { 79, 79, 1 }, { 80, 79, 0 }, { 90, 40, 0 },
        { 100, 100, 0 }, { 10, 120, 0 }, { 119, 80, 0 }, { 120, 80, 1 },
        { 190, 150, 1 }, { 190, 20, 0 },
    };
    int points_ok = 1;
    for (size_t i = 0; i < sizeof(points) / sizeof(points[0]); i++) {
        if (!pixel_is(image, points[i].x, points[i].y, points[i].red ? RED : BLUE)) points_ok = 0;
    }
    check(points_ok, "bounding edges and holes show the expected red/blue pixels");
    XDestroyImage(image);
}

#ifdef HAVE_XTEST
static void drain_events(void)
{
    XEvent ev;
    while (XPending(dpy)) XNextEvent(dpy, &ev);
}

static void click_and_count(Window root, int x, int y, Window shaped, Window backdrop,
                            int *shaped_presses, int *backdrop_presses)
{
    XWarpPointer(dpy, None, root, 0, 0, 0, 0, x, y);
    XSync(dpy, False);
    probe_sleep_us(80000);
    drain_events();
    XTestFakeButtonEvent(dpy, 1, True, 0);
    XTestFakeButtonEvent(dpy, 1, False, 0);
    XSync(dpy, False);
    probe_sleep_us(120000);
    *shaped_presses = 0;
    *backdrop_presses = 0;
    XEvent ev;
    while (XPending(dpy)) {
        XNextEvent(dpy, &ev);
        if (ev.type != ButtonPress) continue;
        if (ev.xbutton.window == shaped) (*shaped_presses)++;
        else if (ev.xbutton.window == backdrop) (*backdrop_presses)++;
    }
}
#endif

static int wait_shape_notify(Display *watch, int shape_base, XShapeEvent *out)
{
    for (int tries = 0; tries < 30; tries++) {
        while (XPending(watch)) {
            XEvent ev;
            XNextEvent(watch, &ev);
            if (ev.type != shape_base) continue;
            memcpy(out, &ev, sizeof(*out));
            return 1;
        }
        probe_sleep_us(20000);
    }
    return 0;
}

static void check_shape_mask(Window root, Window shaped, int origin_x, int origin_y)
{
    unsigned char rows[16 * 4];
    memset(rows, 0, sizeof(rows));
    for (int y = 0; y < 16; y++) rows[y * 4] = 0xff;
    Pixmap mask = XCreatePixmap(dpy, root, 16, 16, 1);
    XImage *bits = XCreateImage(dpy, DefaultVisual(dpy, DefaultScreen(dpy)), 1, XYBitmap, 0,
                                (char *)rows, 16, 16, 32, 4);
    check(mask != None && bits != NULL, "depth-1 mask pixmap and XImage created");
    if (mask == None || bits == NULL) return;
    GC mgc = XCreateGC(dpy, mask, 0, NULL);
    XPutImage(dpy, mask, mgc, bits, 0, 0, 0, 0, 16, 16);
    bits->data = NULL;
    XDestroyImage(bits);
    XFreeGC(dpy, mgc);
    XShapeCombineMask(dpy, shaped, ShapeBounding, 10, 20, mask, ShapeSet);
    XSync(dpy, False);
    XFreePixmap(dpy, mask);
    int count = 0, ordering = 0;
    XRectangle *rects = XShapeGetRectangles(dpy, shaped, ShapeBounding, &count, &ordering);
    int rect_ok = rects != NULL && count == 1 && rects[0].x == 10 && rects[0].y == 20 &&
                  rects[0].width == 8 && rects[0].height == 16;
    printf("info: mask bounding count=%d first=%dx%d+%d+%d\n", count,
           rects ? rects[0].width : 0, rects ? rects[0].height : 0,
           rects ? rects[0].x : 0, rects ? rects[0].y : 0);
    check(rect_ok, "ShapeMask depth-1 bitmap becomes the offset rectangle");
    if (rects != NULL) XFree(rects);
    XImage *image = capture_region(root, origin_x, origin_y);
    if (image == NULL) return;
    long red = 0, blue = 0, other = 0;
    count_pixels(image, &red, &blue, &other);
    printf("info: mask pixels red=%ld blue=%ld other=%ld\n", red, blue, other);
    check(red == 8L * 16 && blue == (long)WINDOW_W * WINDOW_H - 8L * 16 && other == 0,
          "ShapeMask renders red only inside the masked rectangle");
    check(pixel_is(image, 12, 24, RED) && pixel_is(image, 100, 80, BLUE) &&
          pixel_is(image, 8, 20, BLUE) && pixel_is(image, 18, 20, BLUE),
          "mask rectangle edges match the bitmap and offset");
    XDestroyImage(image);
}

int main(void)
{
    dpy = XOpenDisplay(NULL);
    if (dpy == NULL) {
        fprintf(stderr, "shape-probe: cannot open DISPLAY\n");
        return 1;
    }
    int shape_base = 0, shape_error = 0;
    check(XShapeQueryExtension(dpy, &shape_base, &shape_error), "SHAPE extension advertised");
    int major = 0, minor = 0;
    if (XShapeQueryVersion(dpy, &major, &minor)) {
        printf("info: SHAPE version=%d.%d\n", major, minor);
        check(major == 1 && minor >= 1, "SHAPE version is 1.1 or newer");
    } else {
        check(0, "XShapeQueryVersion replies");
    }

    int screen = DefaultScreen(dpy);
    Window root = RootWindow(dpy, screen);
    int screen_w = DisplayWidth(dpy, screen);
    int screen_h = DisplayHeight(dpy, screen);
    int back_x = (screen_w - BACKDROP_W) / 2;
    int back_y = (screen_h - BACKDROP_H) / 2;
    if (back_x < 0) back_x = 0;
    if (back_y < 0) back_y = 0;
    int shaped_x = back_x + 100;
    int shaped_y = back_y + 60;

    XSetWindowAttributes attrs;
    memset(&attrs, 0, sizeof(attrs));
    attrs.override_redirect = True;
    attrs.background_pixel = 0x0000ff;
    attrs.event_mask = ButtonPressMask;
    Window backdrop = XCreateWindow(dpy, root, back_x, back_y, BACKDROP_W, BACKDROP_H, 0,
                                    CopyFromParent, InputOutput, CopyFromParent,
                                    CWOverrideRedirect | CWBackPixel | CWEventMask, &attrs);
    attrs.background_pixel = 0xff0000;
    Window shaped = XCreateWindow(dpy, root, shaped_x, shaped_y, WINDOW_W, WINDOW_H, 0,
                                  CopyFromParent, InputOutput, CopyFromParent,
                                  CWOverrideRedirect | CWBackPixel | CWEventMask, &attrs);
    check(backdrop != None && shaped != None, "backdrop and shaped windows created");

    XRectangle bounding[2] = {
        { 0, 0, BOX, BOX }, { BOX + INPUT_BOX, BOX, BOX, BOX },
    };
    XRectangle input[2] = {
        { 0, 0, INPUT_BOX, INPUT_BOX }, { BOX + INPUT_BOX, BOX, INPUT_BOX, INPUT_BOX },
    };
    XShapeCombineRectangles(dpy, shaped, ShapeBounding, 0, 0, bounding, 2, ShapeSet, Unsorted);
    XShapeCombineRectangles(dpy, shaped, ShapeInput, 0, 0, input, 2, ShapeSet, Unsorted);
    XSync(dpy, False);

    XMapRaised(dpy, backdrop);
    XMapRaised(dpy, shaped);
    GC gc = XCreateGC(dpy, shaped, 0, NULL);
    XSetForeground(dpy, gc, 0x0000ff);
    XFillRectangle(dpy, backdrop, gc, 0, 0, BACKDROP_W, BACKDROP_H);
    XSetForeground(dpy, gc, 0xff0000);
    XFillRectangle(dpy, shaped, gc, 0, 0, WINDOW_W, WINDOW_H);
    XSync(dpy, False);

    check_bounding_pixels(root, shaped_x, shaped_y);

    Window at_input = pointer_target(root, shaped_x + 20, shaped_y + 20);
    check(at_input == shaped, "pointer inside bounding+input targets the shaped window");
    Window at_bounding = pointer_target(root, shaped_x + 60, shaped_y + 60);
    check(at_bounding == backdrop, "pointer inside bounding but outside input falls through to the backdrop");
    Window at_hole = pointer_target(root, shaped_x + 90, shaped_y + 40);
    check(at_hole == backdrop, "pointer in the bounding hole falls through to the backdrop");
    Window at_second = pointer_target(root, shaped_x + 140, shaped_y + 100);
    check(at_second == shaped, "pointer inside the second input rectangle targets the shaped window");

#ifdef HAVE_XTEST
    int dummy = 0;
    if (XTestQueryExtension(dpy, &dummy, &shape_error, &major, &minor)) {
        int sp = 0, bp = 0;
        click_and_count(root, shaped_x + 20, shaped_y + 20, shaped, backdrop, &sp, &bp);
        printf("info: click input shaped=%d backdrop=%d\n", sp, bp);
        check(sp == 1 && bp == 0, "click inside the input shape reaches the shaped window");
        click_and_count(root, shaped_x + 60, shaped_y + 60, shaped, backdrop, &sp, &bp);
        printf("info: click bounding-only shaped=%d backdrop=%d\n", sp, bp);
        check(sp == 0 && bp == 1, "click in bounding-but-not-input reaches the underlying backdrop");
        click_and_count(root, shaped_x + 90, shaped_y + 40, shaped, backdrop, &sp, &bp);
        printf("info: click hole shaped=%d backdrop=%d\n", sp, bp);
        check(sp == 0 && bp == 1, "click in the bounding hole reaches the underlying backdrop");
    } else {
        printf("SKIP: click-through (XTEST extension unavailable)\n");
    }
#else
    printf("SKIP: click-through (libXtst headers missing at build)\n");
#endif

    Display *watch = XOpenDisplay(NULL);
    if (watch != NULL) {
        XShapeSelectInput(watch, shaped, ShapeNotifyMask);
        XSync(watch, False);
        XShapeCombineRectangles(dpy, shaped, ShapeBounding, 0, 0, bounding, 2, ShapeSet, Unsorted);
        XSync(dpy, False);
        XShapeEvent event;
        memset(&event, 0, sizeof(event));
        int got = wait_shape_notify(watch, shape_base, &event);
        printf("info: ShapeNotify set shaped=%d kind=%d %dx%d+%d+%d\n",
               got ? (int)event.shaped : -1, event.kind, event.width, event.height, event.x, event.y);
        check(got && event.window == shaped && event.kind == ShapeBounding && event.shaped,
              "ShapeNotify reports the bounding shape change");

        XShapeCombineMask(dpy, shaped, ShapeBounding, 0, 0, None, ShapeSet);
        XSync(dpy, False);
        memset(&event, 0, sizeof(event));
        got = wait_shape_notify(watch, shape_base, &event);
        printf("info: ShapeNotify remove shaped=%d\n", got ? (int)event.shaped : -1);
        check(got && event.shaped == False, "ShapeMask(None) emits ShapeNotify shaped=false");
        int count = 0, ordering = 0;
        XRectangle *rects = XShapeGetRectangles(dpy, shaped, ShapeBounding, &count, &ordering);
        int restored = rects != NULL && count == 1 && rects[0].x == 0 && rects[0].y == 0 &&
                       rects[0].width == WINDOW_W && rects[0].height == WINDOW_H;
        printf("info: bounding after None count=%d first=%dx%d+%d+%d\n", count,
               rects ? rects[0].width : 0, rects ? rects[0].height : 0,
               rects ? rects[0].x : 0, rects ? rects[0].y : 0);
        check(restored, "ShapeMask(None) restores the default bounding rectangle");
        if (rects != NULL) XFree(rects);
        XCloseDisplay(watch);
    } else {
        printf("SKIP: ShapeNotify (second display connection failed)\n");
    }

    XImage *full = capture_region(root, shaped_x, shaped_y);
    if (full != NULL) {
        long red = 0, blue = 0, other = 0;
        count_pixels(full, &red, &blue, &other);
        printf("info: after None removal red=%ld blue=%ld other=%ld\n", red, blue, other);
        check(red == (long)WINDOW_W * WINDOW_H && blue == 0 && other == 0,
              "removing the bounding shape renders the whole window");
        XDestroyImage(full);
    }

    check_shape_mask(root, shaped, shaped_x, shaped_y);

    XFreeGC(dpy, gc);
    XDestroyWindow(dpy, shaped);
    XDestroyWindow(dpy, backdrop);
    XSync(dpy, False);
    XCloseDisplay(dpy);
    printf("SHAPE RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}
