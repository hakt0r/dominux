/* xfixes-probe — XFixes cursor image/region replies and the XFree86 VidMode
 * mode line used by Mesa/Chromium for glXGetMscRateOML.
 */

#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/cursorfont.h>
#include <X11/extensions/Xfixes.h>
#include <X11/extensions/xf86vmode.h>

#include "probe_common.h"

static int failures;

static void check(int ok, const char *what)
{
    printf("%s: %s\n", ok ? "PASS" : "FAIL", what);
    if (!ok) failures++;
}

static XFixesCursorImage *capture_cursor(Display *dpy)
{
    XSync(dpy, False);
    probe_sleep_us(80000);
    return XFixesGetCursorImage(dpy);
}

int main(void)
{
    Display *dpy = XOpenDisplay(NULL);
    if (dpy == NULL) {
        fprintf(stderr, "xfixes-probe: cannot open DISPLAY\n");
        return 1;
    }
    int screen = DefaultScreen(dpy);
    Window root = RootWindow(dpy, screen);

    int fixes_major = 0, event = 0, error = 0;
    int has_fixes = XQueryExtension(dpy, "XFIXES", &fixes_major, &event, &error);
    check(has_fixes, "XFIXES extension advertised");
    int negotiated_major = 0, negotiated_minor = 0;
    if (has_fixes) {
        check(XFixesQueryVersion(dpy, &negotiated_major, &negotiated_minor),
              "XFixesQueryVersion succeeds");
        printf("info: XFIXES version=%d.%d\n", negotiated_major, negotiated_minor);
    }

    XSetWindowAttributes attrs;
    memset(&attrs, 0, sizeof(attrs));
    attrs.override_redirect = True;
    attrs.background_pixel = 0x203040;
    Window window = XCreateWindow(dpy, root, 300, 200, 200, 150, 0,
                                  CopyFromParent, InputOutput, CopyFromParent,
                                  CWOverrideRedirect | CWBackPixel, &attrs);
    Cursor cursor = XCreateFontCursor(dpy, XC_xterm);
    XDefineCursor(dpy, window, cursor);
    XMapRaised(dpy, window);
    XWarpPointer(dpy, None, root, 0, 0, 0, 0, 400, 275);
    XSync(dpy, False);
    probe_sleep_us(120000);

    if (has_fixes) {
        XFixesCursorImage *image = capture_cursor(dpy);
        check(image != NULL, "XFixesGetCursorImage returns a reply");
        if (image != NULL) {
            int nonzero = 0;
            unsigned long count = (unsigned long)image->width * (unsigned long)image->height;
            if (image->pixels != NULL) {
                for (unsigned long index = 0; index < count; index++) {
                    if (image->pixels[index] != 0) nonzero++;
                }
            }
            printf("info: cursor image %ux%u hot=(%u,%u) pos=(%d,%d) serial=%lu nonzero=%d\n",
                   (unsigned)image->width, (unsigned)image->height,
                   (unsigned)image->xhot, (unsigned)image->yhot,
                   (int)image->x, (int)image->y,
                   (unsigned long)image->cursor_serial, nonzero);
            check(image->width > 0 && image->height > 0, "cursor image has nonzero dimensions");
            check(image->pixels != NULL && nonzero > 0, "cursor image has pixels");
            check(image->xhot < image->width && image->yhot < image->height,
                  "cursor hotspot is inside the image");
            check(abs((int)image->x - 400) <= 2 && abs((int)image->y - 275) <= 2,
                  "cursor image position matches the pointer");
            XFree(image);
        }

        XRectangle rects[2];
        rects[0].x = 10;
        rects[0].y = 20;
        rects[0].width = 30;
        rects[0].height = 40;
        rects[1].x = 50;
        rects[1].y = 60;
        rects[1].width = 70;
        rects[1].height = 80;
        XserverRegion region = XFixesCreateRegion(dpy, rects, 2);
        XSync(dpy, False);
        int fetched = 0;
        XRectangle *got = XFixesFetchRegion(dpy, region, &fetched);
        int region_ok = got != NULL && fetched == 2 &&
                        got[0].x == 10 && got[0].y == 20 && got[0].width == 30 && got[0].height == 40 &&
                        got[1].x == 50 && got[1].y == 60 && got[1].width == 70 && got[1].height == 80;
        printf("info: XFixes region count=%d first=%dx%d+%d+%d\n", fetched,
               got == NULL ? 0 : (int)got[0].width, got == NULL ? 0 : (int)got[0].height,
               got == NULL ? 0 : (int)got[0].x, got == NULL ? 0 : (int)got[0].y);
        check(region_ok, "XFixesCreateRegion/FetchRegion round-trips the rectangles");
        if (got != NULL) XFree(got);
        XFixesDestroyRegion(dpy, region);
        XSync(dpy, False);
    }

    int vm_major_opcode = 0, vm_event = 0, vm_error = 0;
    int has_vidmode = XQueryExtension(dpy, "XFree86-VidModeExtension",
                                      &vm_major_opcode, &vm_event, &vm_error);
    check(has_vidmode, "XFree86-VidModeExtension advertised");
    if (has_vidmode) {
        int vm_major = 0, vm_minor = 0;
        check(XF86VidModeQueryVersion(dpy, &vm_major, &vm_minor),
              "XF86VidModeQueryVersion succeeds");
        printf("info: VidMode version=%d.%d\n", vm_major, vm_minor);
        int dotclock = 0;
        XF86VidModeModeLine mode;
        memset(&mode, 0, sizeof(mode));
        int mode_ok = XF86VidModeGetModeLine(dpy, screen, &dotclock, &mode);
        double refresh = mode.htotal > 0 && mode.vtotal > 0
            ? (double)dotclock * 1000.0 / ((double)mode.htotal * (double)mode.vtotal)
            : 0.0;
        printf("info: modeline %ux%u clock=%d htotal=%u vtotal=%u refresh=%.2f\n",
               (unsigned)mode.hdisplay, (unsigned)mode.vdisplay, dotclock,
               (unsigned)mode.htotal, (unsigned)mode.vtotal, refresh);
        check(mode_ok && dotclock > 0 && mode.hdisplay > 0 && mode.vdisplay > 0,
              "GetModeLine reports the active timing");
        check(mode.htotal > mode.hdisplay && mode.vtotal > mode.vdisplay,
              "mode line totals exceed visible dimensions");
        int mode_count = 0;
        XF86VidModeModeInfo **modes = NULL;
        int all_ok = XF86VidModeGetAllModeLines(dpy, screen, &mode_count, &modes);
        check(all_ok && mode_count >= 1 && modes != NULL,
              "GetAllModeLines reports at least one mode");
        if (modes != NULL) XFree(modes);
    }

    XUndefineCursor(dpy, window);
    XFreeCursor(dpy, cursor);
    XDestroyWindow(dpy, window);
    XSync(dpy, False);
    XCloseDisplay(dpy);
    printf("XFIXES RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}
