/* enter-probe — core Enter/Leave crossings between parent, child and sibling
 * windows, including detail/child fields and Enter-before-Motion ordering.
 */

#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

#include "probe_common.h"

#define PARENT_X 200
#define PARENT_Y 150
#define PARENT_W 420
#define PARENT_H 320
#define CHILD_X 40
#define CHILD_Y 60
#define CHILD_W 200
#define CHILD_H 160
#define SIBLING_X 280
#define SIBLING_Y 60
#define SIBLING_W 100
#define SIBLING_H 120

#define DETAIL_ANCESTOR 0
#define DETAIL_INFERIOR 2
#define DETAIL_NONLINEAR 3
#define MAX_EVENTS 128

typedef struct {
    int type;
    int detail;
    Window event;
    Window child;
    int root_x;
    int root_y;
    int event_x;
    int event_y;
} probe_event;

static Display *dpy;
static Window parent_w;
static Window child_w;
static Window sibling_w;
static probe_event events[MAX_EVENTS];
static int event_count;
static int failures;

static void check(int ok, const char *what)
{
    printf("%s: %s\n", ok ? "PASS" : "FAIL", what);
    if (!ok) failures++;
}

static void record_event(const XEvent *ev)
{
    if (event_count >= MAX_EVENTS) return;
    probe_event *out = &events[event_count];
    out->type = ev->type;
    out->detail = 0;
    out->event = 0;
    out->child = 0;
    out->root_x = 0;
    out->root_y = 0;
    out->event_x = 0;
    out->event_y = 0;
    if (ev->type == EnterNotify || ev->type == LeaveNotify) {
        const XCrossingEvent *cross = &ev->xcrossing;
        out->detail = cross->detail;
        out->event = cross->window;
        out->child = cross->subwindow;
        out->root_x = cross->x_root;
        out->root_y = cross->y_root;
        out->event_x = cross->x;
        out->event_y = cross->y;
    } else if (ev->type == MotionNotify) {
        const XMotionEvent *motion = &ev->xmotion;
        out->event = motion->window;
        out->root_x = motion->x_root;
        out->root_y = motion->y_root;
        out->event_x = motion->x;
        out->event_y = motion->y;
    } else {
        return;
    }
    event_count++;
}

static void drain_events(void)
{
    while (XPending(dpy) > 0) {
        XEvent ev;
        XNextEvent(dpy, &ev);
        record_event(&ev);
    }
}

static void warp_to(int x, int y)
{
    event_count = 0;
    XWarpPointer(dpy, None, DefaultRootWindow(dpy), 0, 0, 0, 0, x, y);
    XSync(dpy, False);
    probe_sleep_us(60000);
    drain_events();
}

static int count_events(int type, Window window)
{
    int count = 0;
    for (int i = 0; i < event_count; i++) {
        if (events[i].type == type && events[i].event == window) count++;
    }
    return count;
}

static int first_index(int type, Window window)
{
    for (int i = 0; i < event_count; i++) {
        if (events[i].type == type && events[i].event == window) return i;
    }
    return -1;
}

static const probe_event *find_event(int type, Window window)
{
    int index = first_index(type, window);
    return index < 0 ? NULL : &events[index];
}

static int query_child(Window window, int *root_x, int *root_y, int *win_x, int *win_y)
{
    Window root_return = 0;
    Window child_return = 0;
    int wx = 0, wy = 0;
    unsigned int mask = 0;
    XQueryPointer(dpy, window, &root_return, &child_return, root_x, root_y, &wx, &wy, &mask);
    XSync(dpy, False);
    if (win_x != NULL) *win_x = wx;
    if (win_y != NULL) *win_y = wy;
    return (int)child_return;
}

static void check_crossing(const char *label, int type, Window window, int detail, Window child)
{
    const probe_event *ev = find_event(type, window);
    int okay = ev != NULL && ev->detail == detail && ev->child == child;
    printf("%s: %s type=%s detail=%d child=0x%lx\n", okay ? "PASS" : "FAIL", label,
           type == EnterNotify ? "Enter" : "Leave",
           ev == NULL ? -1 : ev->detail,
           ev == NULL ? 0UL : (unsigned long)ev->child);
    if (!okay) failures++;
}

static void check_coords(const char *label, int type, Window window, int root_x, int root_y, int local_x, int local_y)
{
    const probe_event *ev = find_event(type, window);
    int okay = ev != NULL && ev->root_x == root_x && ev->root_y == root_y &&
               ev->event_x == local_x && ev->event_y == local_y;
    printf("%s: %s root=(%d,%d) local=(%d,%d)\n", okay ? "PASS" : "FAIL", label,
           ev == NULL ? -1 : ev->root_x, ev == NULL ? -1 : ev->root_y,
           ev == NULL ? -1 : ev->event_x, ev == NULL ? -1 : ev->event_y);
    if (!okay) failures++;
}

static void check_enter_before_motion(const char *label, Window window)
{
    int enter_at = first_index(EnterNotify, window);
    int motion_at = first_index(MotionNotify, window);
    int okay = motion_at < 0 || (enter_at >= 0 && enter_at < motion_at);
    printf("%s: %s enter_index=%d motion_index=%d\n", okay ? "PASS" : "FAIL", label, enter_at, motion_at);
    if (!okay) failures++;
}

int main(void)
{
    dpy = XOpenDisplay(NULL);
    if (dpy == NULL) {
        fprintf(stderr, "enter-probe: cannot open DISPLAY\n");
        return 1;
    }
    int screen = DefaultScreen(dpy);
    Window root = RootWindow(dpy, screen);
    XSetWindowAttributes attrs;
    memset(&attrs, 0, sizeof(attrs));
    attrs.override_redirect = True;
    attrs.background_pixel = 0x102030;
    parent_w = XCreateWindow(dpy, root, PARENT_X, PARENT_Y, PARENT_W, PARENT_H, 0,
                             CopyFromParent, InputOutput, CopyFromParent,
                             CWOverrideRedirect | CWBackPixel, &attrs);
    attrs.background_pixel = 0x802020;
    child_w = XCreateWindow(dpy, parent_w, CHILD_X, CHILD_Y, CHILD_W, CHILD_H, 0,
                            CopyFromParent, InputOutput, CopyFromParent,
                            CWOverrideRedirect | CWBackPixel, &attrs);
    attrs.background_pixel = 0x208020;
    sibling_w = XCreateWindow(dpy, parent_w, SIBLING_X, SIBLING_Y, SIBLING_W, SIBLING_H, 0,
                              CopyFromParent, InputOutput, CopyFromParent,
                              CWOverrideRedirect | CWBackPixel, &attrs);
    long mask = EnterWindowMask | LeaveWindowMask | PointerMotionMask;
    XSelectInput(dpy, parent_w, mask);
    XSelectInput(dpy, child_w, mask);
    XSelectInput(dpy, sibling_w, mask);
    XMapWindow(dpy, parent_w);
    XMapWindow(dpy, child_w);
    XMapWindow(dpy, sibling_w);
    XSync(dpy, False);
    probe_sleep_us(180000);

    int parent_out_x = PARENT_X + 20;
    int parent_out_y = PARENT_Y + PARENT_H - 20;
    int child_x = PARENT_X + CHILD_X + CHILD_W / 2;
    int child_y = PARENT_Y + CHILD_Y + CHILD_H / 2;
    int sibling_x = PARENT_X + SIBLING_X + SIBLING_W / 2;
    int sibling_y = PARENT_Y + SIBLING_Y + SIBLING_H / 2;

    warp_to(parent_out_x, parent_out_y);
    event_count = 0;

    warp_to(child_x, child_y);
    check(count_events(EnterNotify, parent_w) + count_events(LeaveNotify, parent_w) == 1,
          "parent->child: one parent crossing");
    check(count_events(EnterNotify, child_w) == 1 && count_events(LeaveNotify, child_w) == 0,
          "parent->child: one child Enter");
    check(count_events(EnterNotify, sibling_w) + count_events(LeaveNotify, sibling_w) == 0,
          "parent->child: sibling untouched");
    check_crossing("parent->child: Leave(parent)", LeaveNotify, parent_w, DETAIL_INFERIOR, child_w);
    check_crossing("parent->child: Enter(child)", EnterNotify, child_w, DETAIL_ANCESTOR, 0);
    check_coords("parent->child: Leave(parent) coords", LeaveNotify, parent_w, child_x, child_y,
                 CHILD_X + CHILD_W / 2, CHILD_Y + CHILD_H / 2);
    check_coords("parent->child: Enter(child) coords", EnterNotify, child_w, child_x, child_y,
                 CHILD_W / 2, CHILD_H / 2);
    check_enter_before_motion("parent->child: Enter before Motion", child_w);
    int qx = 0, qy = 0, wx = 0, wy = 0;
    int qchild = query_child(parent_w, &qx, &qy, &wx, &wy);
    check(qchild == (int)child_w && qx == child_x && qy == child_y,
          "parent->child: QueryPointer(parent) reports child at destination");

    warp_to(parent_out_x, parent_out_y);
    check_crossing("child->parent: Leave(child)", LeaveNotify, child_w, DETAIL_ANCESTOR, 0);
    check_crossing("child->parent: Enter(parent)", EnterNotify, parent_w, DETAIL_INFERIOR, 0);
    check(count_events(EnterNotify, parent_w) == 1 && count_events(LeaveNotify, child_w) == 1,
          "child->parent: one crossing each direction");
    check_coords("child->parent: Enter(parent) coords", EnterNotify, parent_w,
                 parent_out_x, parent_out_y, 20, PARENT_H - 20);
    qchild = query_child(parent_w, &qx, &qy, &wx, &wy);
    check(qchild == 0 && qx == parent_out_x && qy == parent_out_y,
          "child->parent: QueryPointer(parent) reports no child");

    warp_to(child_x, child_y);
    warp_to(sibling_x, sibling_y);
    check_crossing("sibling: Leave(child)", LeaveNotify, child_w, DETAIL_NONLINEAR, 0);
    check_crossing("sibling: Enter(sibling)", EnterNotify, sibling_w, DETAIL_NONLINEAR, 0);
    check(count_events(EnterNotify, parent_w) + count_events(LeaveNotify, parent_w) == 0,
          "sibling: no parent Leave/Enter");
    check_coords("sibling: Enter(sibling) coords", EnterNotify, sibling_w, sibling_x, sibling_y,
                 SIBLING_W / 2, SIBLING_H / 2);
    check_enter_before_motion("sibling: Enter before Motion", sibling_w);
    qchild = query_child(parent_w, &qx, &qy, &wx, &wy);
    check(qchild == (int)sibling_w && qx == sibling_x && qy == sibling_y,
          "sibling: QueryPointer(parent) reports sibling at destination");

    warp_to(child_x, child_y);
    check_crossing("sibling->child: Leave(sibling)", LeaveNotify, sibling_w, DETAIL_NONLINEAR, 0);
    check_crossing("sibling->child: Enter(child)", EnterNotify, child_w, DETAIL_NONLINEAR, 0);
    check(count_events(EnterNotify, parent_w) + count_events(LeaveNotify, parent_w) == 0,
          "sibling->child: no parent Leave/Enter");

    XDestroyWindow(dpy, child_w);
    XDestroyWindow(dpy, sibling_w);
    XDestroyWindow(dpy, parent_w);
    XSync(dpy, False);
    XCloseDisplay(dpy);
    printf("ENTER RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}
