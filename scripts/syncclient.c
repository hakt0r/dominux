/*
 * syncclient — the client half of EWMH _NET_WM_SYNC_REQUEST.
 *
 *   ./syncclient [display] [seconds]
 *
 * It advertises _NET_WM_SYNC_REQUEST in WM_PROTOCOLS, picks up the counter the
 * window manager publishes in _NET_WM_SYNC_REQUEST_COUNTER, and bumps that
 * counter once per rendered frame after every ConfigureNotify. That is exactly
 * what i3 needs to make a resize tearing-free, so the run measures whether the
 * window manager completes the handshake and whether each resize is answered by
 * one frame.
 *
 * Exit status is 0 when the counter appeared and every configure was followed by
 * a frame bump.
 */

#define _POSIX_C_SOURCE 200809L

#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/Xatom.h>
#include <X11/extensions/sync.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define DEFAULT_SECONDS 12
#define WAIT_TICKS 60

static Display *dpy;
static Window win;
static Atom protocol_atom;
static Atom counter_atom;
static Atom request_atom;
static XSyncCounter counter;
static long long counter_value;
static int configures;
static int frames;
static int bumps;
static int sync_visible;

static long long now_ms(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000LL + ts.tv_nsec / 1000000LL;
}

static long long value_ll(XSyncValue value)
{
    return (long long)XSyncValueHigh32(value) * 4294967296LL + (long long)XSyncValueLow32(value);
}

static void read_counter(void)
{
    Atom type;
    int format;
    unsigned long count;
    unsigned long after;
    unsigned char *data = NULL;

    if (XGetWindowProperty(dpy, win, counter_atom, 0, 1, False, XA_CARDINAL,
                           &type, &format, &count, &after, &data) != Success)
        return;
    if (data == NULL)
        return;
    if (type == XA_CARDINAL && format == 32 && count == 1) {
        counter = *(unsigned long *)data;
        sync_visible = 1;
        printf("syncclient: counter id=%lu\n", (unsigned long)counter);
        fflush(stdout);
    }
    XFree(data);
}

static void bump(void)
{
    XSyncValue one;

    if (sync_visible == 0 || counter == 0)
        return;
    XSyncIntToValue(&one, 1);
    XSyncChangeCounter(dpy, counter, one);
    counter_value++;
    bumps++;
    XFlush(dpy);
}

static void paint(int width, int height, int frame)
{
    GC gc = XCreateGC(dpy, win, 0, NULL);

    XSetForeground(dpy, gc, (unsigned long)(0x202020 + (frame * 7919) % 0xd0d0d0));
    XFillRectangle(dpy, win, gc, 0, 0, (unsigned int)width, (unsigned int)height);
    XSetForeground(dpy, gc, 0xffffff);
    XDrawLine(dpy, win, gc, 0, 0, width, height);
    XFreeGC(dpy, gc);
    XFlush(dpy);
}

static void on_configure(XConfigureEvent *event)
{
    configures++;
    printf("syncclient: configure w=%d h=%d frames=%d bumps=%d\n",
           event->width, event->height, frames, bumps);
    fflush(stdout);
    paint(event->width, event->height, frames);
    frames++;
    bump();
}

static void on_sync_request(XClientMessageEvent *event)
{
    XSyncValue target;

    if (sync_visible == 0 || counter == 0)
        return;
    XSyncIntsToValue(&target, (unsigned int)event->data.l[0], (int)event->data.l[1]);
    XSyncSetCounter(dpy, counter, target);
    counter_value = value_ll(target);
    printf("syncclient: set-counter to %lld\n", counter_value);
    fflush(stdout);
}

static void dispatch(XEvent *event)
{
    if (event->type == ConfigureNotify)
        on_configure(&event->xconfigure);
    else if (event->type == PropertyNotify && event->xproperty.atom == counter_atom)
        read_counter();
    else if (event->type == ClientMessage && (Atom)event->xclient.message_type == request_atom)
        on_sync_request(&event->xclient);
}

static Window make_window(void)
{
    XSetWindowAttributes swa;
    XSizeHints hints;
    XEvent event;

    memset(&swa, 0, sizeof(swa));
    swa.background_pixel = 0x202020;
    swa.event_mask = ExposureMask | StructureNotifyMask | PropertyChangeMask;
    win = XCreateWindow(dpy, RootWindow(dpy, DefaultScreen(dpy)), 60, 60, 400, 300, 0,
                        CopyFromParent, InputOutput, CopyFromParent,
                        CWBackPixel | CWEventMask, &swa);
    memset(&hints, 0, sizeof(hints));
    hints.flags = USSize | PSize | PMinSize;
    hints.width = 400;
    hints.height = 300;
    hints.min_width = 64;
    hints.min_height = 64;
    XSetWMNormalHints(dpy, win, &hints);
    XChangeProperty(dpy, win, XInternAtom(dpy, "WM_PROTOCOLS", False), XA_ATOM, 32,
                    PropModeReplace, (unsigned char *)&protocol_atom, 1);
    XStoreName(dpy, win, "syncclient");
    XMapWindow(dpy, win);
    XSync(dpy, False);
    while (XCheckTypedWindowEvent(dpy, win, ConfigureNotify, &event) == True)
        on_configure(&event.xconfigure);
    return win;
}

static int wait_for_counter(void)
{
    int tick;

    for (tick = 0; tick < WAIT_TICKS; tick++) {
        if (XPending(dpy) > 0) {
            XEvent event;
            XNextEvent(dpy, &event);
            dispatch(&event);
            if (sync_visible == 1)
                return 1;
        } else {
            struct timespec ts = { 0, 50 * 1000 * 1000 };
            nanosleep(&ts, NULL);
        }
    }
    return 0;
}

int main(int argc, char **argv)
{
    const char *name = argc > 1 ? argv[1] : NULL;
    int seconds = argc > 2 ? atoi(argv[2]) : DEFAULT_SECONDS;
    long long deadline;

    dpy = XOpenDisplay(name);
    if (dpy == NULL) {
        fprintf(stderr, "syncclient: cannot open display %s\n", name == NULL ? "$DISPLAY" : name);
        return 2;
    }
    protocol_atom = XInternAtom(dpy, "_NET_WM_SYNC_REQUEST", False);
    counter_atom = XInternAtom(dpy, "_NET_WM_SYNC_REQUEST_COUNTER", False);
    request_atom = XInternAtom(dpy, "_NET_WM_SYNC_REQUEST", False);
    make_window();

    printf("syncclient: window=0x%lx\n", (unsigned long)win);
    fflush(stdout);
    if (wait_for_counter() == 0) {
        printf("syncclient: counter absent after the window mapped\n");
        fflush(stdout);
    }

    deadline = now_ms() + (long long)seconds * 1000LL;
    while (now_ms() < deadline) {
        while (XPending(dpy) > 0) {
            XEvent event;
            XNextEvent(dpy, &event);
            dispatch(&event);
        }
        {
            struct timespec ts = { 0, 2 * 1000 * 1000 };
            nanosleep(&ts, NULL);
        }
    }

    printf("syncclient: summary counter=%llu configures=%d frames=%d bumps=%d final=%lld\n",
           (unsigned long long)counter, configures, frames, bumps, counter_value);
    XCloseDisplay(dpy);
    return sync_visible == 1 && configures > 0 && bumps >= configures ? 0 : 1;
}
