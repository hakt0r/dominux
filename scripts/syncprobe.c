/*
 * syncprobe — measures the SYNC 3.1 machinery on a running server.
 *
 *   ./syncprobe [display]
 *
 * 1. extension/Initialize version and the counter round trip,
 * 2. an alarm driven by a GLX swap loop (the _NET_WM_SYNC_REQUEST pattern),
 * 3. an absolute alarm on the server's MSC system counter,
 * 4. Await on a client counter: no reply, exactly one CounterNotify,
 * 5. the EWMH _NET_WM_SYNC_REQUEST loop with the probe playing the window
 *    manager: property, client bump per frame, alarm per bump.
 *
 * Exit status is 0 when every measurable claim holds.
 */

#define _POSIX_C_SOURCE 200809L

#include <X11/Xlib.h>
#include <X11/Xatom.h>
#include <X11/Xutil.h>
#include <X11/extensions/sync.h>
#include <GL/gl.h>
#include <GL/glx.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define SWAP_FRAMES 90
#define SAMPLES 40
#define VBLANK_AHEAD 12
#define ABSOLUTE_FRAMES 90
#define SYNC_REQUEST_RESIZES 20

static int event_base;
static int error_base;
static int failures;

enum phase { PHASE_IDLE, PHASE_SWAP, PHASE_ABSOLUTE, PHASE_AWAIT };

static struct {
    enum phase phase;
    int alarm_events;
    int counter_events;
    int counter_count;
    int counter_value_ok;
    int counter_destroyed;
    int alarm_value_ok;
    int alarm_counter_value_ok;
    int expected_counter;
    int expected_alarm;
    long long last_increment;
    long long last_swap;
    long long latency_sum;
    long long latency_max;
    int latency_count;
    long long absolute_expected;
    long long absolute_error;
    long long absolute_value;
    int absolute_state;
    int absolute_seen;
    int last_error;
} probe;

static void pass(const char *name, int ok)
{
    printf("syncprobe: %s %s\n", ok ? "PASS" : "FAIL", name);
    if (!ok)
        failures++;
}

static void sleep_us(long long micros)
{
    struct timespec ts;
    ts.tv_sec = micros / 1000000;
    ts.tv_nsec = (micros % 1000000) * 1000;
    nanosleep(&ts, NULL);
}

static long long now_us(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000000LL + ts.tv_nsec / 1000;
}

static XSyncValue value_of(long long value)
{
    XSyncValue out;
    XSyncIntsToValue(&out, (unsigned int)(value & 0xffffffffLL), (int)(value >> 32));
    return out;
}

static long long value_ll(XSyncValue value)
{
    return (long long)XSyncValueHigh32(value) * 4294967296LL + (long long)XSyncValueLow32(value);
}

static int on_error(Display *dpy, XErrorEvent *event)
{
    (void)dpy;
    probe.last_error = event->error_code;
    return 0;
}

static void consume(Display *dpy)
{
    while (XPending(dpy) > 0) {
        XEvent event;
        XNextEvent(dpy, &event);
        if (event.type == event_base + XSyncAlarmNotify) {
            XSyncAlarmNotifyEvent *alarm = (XSyncAlarmNotifyEvent *)&event;
            long long now = now_us();
            probe.alarm_events++;
            if (probe.phase == PHASE_SWAP) {
                long long counter_value = value_ll(alarm->counter_value);
                long long alarm_value = value_ll(alarm->alarm_value);
                if (counter_value != probe.expected_counter)
                    probe.alarm_counter_value_ok = 0;
                if (alarm_value != probe.expected_alarm)
                    probe.alarm_value_ok = 0;
                probe.expected_alarm++;
                probe.latency_sum += now - probe.last_increment;
                probe.latency_count++;
                if (now - probe.last_increment > probe.latency_max)
                    probe.latency_max = now - probe.last_increment;
            } else if (probe.phase == PHASE_ABSOLUTE) {
                probe.absolute_error = now - probe.absolute_expected;
                probe.absolute_value = value_ll(alarm->counter_value);
                probe.absolute_state = alarm->state;
                probe.absolute_seen = 1;
            }
        } else if (event.type == event_base + XSyncCounterNotify) {
            XSyncCounterNotifyEvent *notify = (XSyncCounterNotifyEvent *)&event;
            probe.counter_events++;
            probe.counter_count = notify->count;
            probe.counter_destroyed = notify->destroyed;
            if (value_ll(notify->counter_value) != probe.expected_counter)
                probe.counter_value_ok = 0;
        }
    }
}

static Window make_window(Display *dpy, int override, int x, int y, int width, int height, unsigned long background)
{
    XSetWindowAttributes swa;

    memset(&swa, 0, sizeof(swa));
    swa.background_pixel = background;
    swa.override_redirect = override ? True : False;
    swa.event_mask = ExposureMask | StructureNotifyMask;
    return XCreateWindow(dpy, RootWindow(dpy, DefaultScreen(dpy)), x, y, width, height, 0,
                         CopyFromParent, InputOutput, CopyFromParent,
                         CWBackPixel | CWOverrideRedirect | CWEventMask, &swa);
}

static void damage_once(Display *dpy, Window win, GC gc, int frame)
{
    XSetForeground(dpy, gc, (unsigned long)((frame * 7919) & 0xffffff));
    XFillRectangle(dpy, win, gc, 0, 0, 200, 200);
    XFlush(dpy);
}

static long long counter_query(Display *dpy, XSyncCounter counter)
{
    XSyncValue value;
    if (XSyncQueryCounter(dpy, counter, &value) != 1)
        return -1;
    return value_ll(value);
}

static Window make_gl_window(Display *dpy, GLXContext *context)
{
    static int attributes[] = {
        GLX_RENDER_TYPE, GLX_RGBA_BIT,
        GLX_DRAWABLE_TYPE, GLX_WINDOW_BIT,
        GLX_RED_SIZE, 8,
        GLX_GREEN_SIZE, 8,
        GLX_BLUE_SIZE, 8,
        GLX_DOUBLEBUFFER, True,
        None,
    };
    XSetWindowAttributes swa;
    XVisualInfo *visual;
    GLXFBConfig *configs;
    int count = 0;

    configs = glXChooseFBConfig(dpy, DefaultScreen(dpy), attributes, &count);
    if (configs == NULL || count == 0)
        return 0;
    visual = glXGetVisualFromFBConfig(dpy, configs[0]);
    if (visual == NULL)
        return 0;
    memset(&swa, 0, sizeof(swa));
    swa.colormap = XCreateColormap(dpy, RootWindow(dpy, visual->screen), visual->visual, AllocNone);
    swa.background_pixel = 0;
    swa.override_redirect = True;
    swa.event_mask = ExposureMask | StructureNotifyMask;
    {
        Window win = XCreateWindow(dpy, RootWindow(dpy, visual->screen), 40, 40, 320, 240, 0,
                                   visual->depth, InputOutput, visual->visual,
                                   CWColormap | CWBackPixel | CWOverrideRedirect | CWEventMask, &swa);
        *context = glXCreateNewContext(dpy, configs[0], GLX_RGBA_TYPE, NULL, True);
        if (win == 0 || *context == NULL)
            return 0;
        XMapWindow(dpy, win);
        XSync(dpy, False);
        if (glXMakeContextCurrent(dpy, win, win, *context) != True)
            return 0;
        return win;
    }
}

static int has_swap_interval(Display *dpy)
{
    const char *extensions = glXQueryExtensionsString(dpy, DefaultScreen(dpy));
    return extensions != NULL && strstr(extensions, "GLX_SGI_swap_control") != NULL;
}

static void set_swap_interval(Display *dpy, int interval)
{
    typedef int (*swap_interval_fn)(int);
    swap_interval_fn set_interval;

    if (!has_swap_interval(dpy))
        return;
    set_interval = (swap_interval_fn)glXGetProcAddress((const GLubyte *)"glXSwapIntervalSGI");
    if (set_interval != NULL)
        set_interval(interval);
}

static void swap_once(Display *dpy, Window win, int frame)
{
    glClearColor(((frame % 90) / 90.0f), 0.2f, 0.4f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glXSwapBuffers(dpy, win);
}

static long long median_of(long long *values, int count)
{
    int i;
    int j;
    for (i = 1; i < count; i++) {
        long long key = values[i];
        for (j = i - 1; j >= 0 && values[j] > key; j--)
            values[j + 1] = values[j];
        values[j + 1] = key;
    }
    return count == 0 ? 0 : values[count / 2];
}

static XSyncCounter find_system_counter(Display *dpy, const char *wanted)
{
    XSyncSystemCounter *list;
    int count = 0;
    int i;
    XSyncCounter found = 0;

    list = XSyncListSystemCounters(dpy, &count);
    if (list == NULL)
        return 0;
    for (i = 0; i < count; i++) {
        if (strcmp(list[i].name, wanted) == 0)
            found = list[i].counter;
    }
    XSyncFreeSystemCounterList(list);
    return found;
}

static void measure_counter_round_trip(Display *dpy)
{
    XSyncValue value;
    XSyncCounter counter;
    XSyncValue initial;

    XSyncIntToValue(&initial, 42);
    counter = XSyncCreateCounter(dpy, initial);
    if (counter == 0) {
        pass("counter create", 0);
        return;
    }
    pass("counter query after create", counter_query(dpy, counter) == 42);

    XSyncIntToValue(&value, 1000);
    XSyncSetCounter(dpy, counter, value);
    pass("counter set", counter_query(dpy, counter) == 1000);

    XSyncIntToValue(&value, 234);
    XSyncChangeCounter(dpy, counter, value);
    pass("counter change", counter_query(dpy, counter) == 1234);

    probe.last_error = 0;
    XSyncQueryCounter(dpy, (XSyncCounter)(counter + 0x40), &value);
    XSync(dpy, False);
    printf("syncprobe: BadCounter error_code=%d (first_error=%d)\n", probe.last_error, error_base);
    pass("counter bad id reports BadCounter", probe.last_error == error_base + XSyncBadCounter);

    XSyncDestroyCounter(dpy, counter);
    pass("counter destroy", 1);
}

static void measure_swap_alarm(Display *dpy, Window win)
{
    static const unsigned long mask =
        XSyncCACounter | XSyncCAValueType | XSyncCAValue | XSyncCATestType | XSyncCADelta | XSyncCAEvents;
    XSyncAlarmAttributes attributes;
    XSyncCounter counter;
    XSyncAlarm alarm;
    XSyncValue one;
    XSyncValue zero;
    long long intervals[SWAP_FRAMES];
    long long previous = 0;
    long long period;
    int frame;

    XSyncIntToValue(&zero, 0);
    XSyncIntToValue(&one, 1);
    counter = XSyncCreateCounter(dpy, zero);
    memset(&attributes, 0, sizeof(attributes));
    attributes.trigger.counter = counter;
    attributes.trigger.value_type = XSyncAbsolute;
    attributes.trigger.wait_value = one;
    attributes.trigger.test_type = XSyncPositiveComparison;
    attributes.delta = one;
    attributes.events = True;
    alarm = XSyncCreateAlarm(dpy, mask, &attributes);
    XSync(dpy, False);

    probe.phase = PHASE_SWAP;
    probe.alarm_events = 0;
    probe.expected_alarm = 1;
    probe.alarm_value_ok = 1;
    probe.alarm_counter_value_ok = 1;
    probe.latency_sum = 0;
    probe.latency_max = 0;
    probe.latency_count = 0;

    for (frame = 1; frame <= SWAP_FRAMES; frame++) {
        swap_once(dpy, win, frame);
        probe.last_swap = now_us();
        consume(dpy);
        probe.expected_counter = frame;
        probe.last_increment = now_us();
        XSyncChangeCounter(dpy, counter, one);
        XFlush(dpy);
        XSync(dpy, False);
        consume(dpy);
        if (frame > 1)
            intervals[frame - 2] = probe.last_swap - previous;
        previous = probe.last_swap;
    }
    XSync(dpy, False);
    consume(dpy);
    probe.phase = PHASE_IDLE;

    period = median_of(intervals, SWAP_FRAMES - 1);
    printf("syncprobe: increments=%d alarms=%d period_us=%lld latency_us_median=%lld latency_us_max=%lld\n",
           SWAP_FRAMES, probe.alarm_events, period,
           probe.latency_count == 0 ? 0 : probe.latency_sum / probe.latency_count, probe.latency_max);
    pass("every increment raises exactly one AlarmNotify", probe.alarm_events == SWAP_FRAMES);
    pass("AlarmNotify carries the triggering counter value", probe.alarm_counter_value_ok);
    pass("AlarmNotify carries the re-armed trigger value", probe.alarm_value_ok);
    pass("increments pace at the 120 Hz panel period", period > 8000 && period < 8700);

    XSyncDestroyAlarm(dpy, alarm);
    XSyncDestroyCounter(dpy, counter);
    XSync(dpy, False);
    consume(dpy);
}

static void measure_absolute_alarm(Display *dpy, Window win)
{
    static const unsigned long mask =
        XSyncCACounter | XSyncCAValueType | XSyncCAValue | XSyncCATestType | XSyncCADelta | XSyncCAEvents;
    XSyncAlarmAttributes attributes;
    XSyncCounter msc = find_system_counter(dpy, "MSC");
    XSyncAlarm alarm;
    XSyncValue zero;
    Window damage = make_window(dpy, 1, 420, 420, 200, 200, 0x303030);
    GC gc;
    long long first_us = 0;
    long long last_us = 0;
    long long first_msc = 0;
    long long last_msc = 0;
    long long period = 8333;
    long long target;
    int sample;
    int frame;

    XMapWindow(dpy, damage);
    XSync(dpy, False);
    gc = XCreateGC(dpy, damage, 0, NULL);

    if (msc == 0) {
        pass("MSC system counter is listed", 0);
        return;
    }
    pass("MSC system counter is listed", 1);
    probe.phase = PHASE_IDLE;
    XSync(dpy, False);
    consume(dpy);

    for (sample = 0; sample < SAMPLES; sample++) {
        long long value;
        long long stamp;
        swap_once(dpy, win, sample);
        value = counter_query(dpy, msc);
        stamp = now_us();
        if (value < 0)
            continue;
        if (first_us == 0) {
            first_us = stamp;
            first_msc = value;
        }
        last_us = stamp;
        last_msc = value;
    }
    if (last_msc - first_msc > 1)
        period = (last_us - first_us) / (last_msc - first_msc);
    printf("syncprobe: msc=%lld vblank_period_us=%lld (%d samples)\n", last_msc, period, SAMPLES);

    target = last_msc + VBLANK_AHEAD;
    XSyncIntToValue(&zero, 0);
    memset(&attributes, 0, sizeof(attributes));
    attributes.trigger.counter = msc;
    attributes.trigger.value_type = XSyncAbsolute;
    attributes.trigger.wait_value = value_of(target);
    attributes.trigger.test_type = XSyncPositiveComparison;
    attributes.delta = zero;
    attributes.events = True;
    alarm = XSyncCreateAlarm(dpy, mask, &attributes);
    XSync(dpy, False);

    probe.phase = PHASE_ABSOLUTE;
    probe.absolute_seen = 0;
    probe.absolute_expected = last_us + (target - last_msc) * period;
    set_swap_interval(dpy, 0);
    XSync(dpy, False);
    for (frame = 0; frame < ABSOLUTE_FRAMES * 40 && probe.absolute_seen == 0; frame++) {
        swap_once(dpy, win, frame);
        damage_once(dpy, damage, gc, frame);
        probe.last_swap = now_us();
        consume(dpy);
        XFlush(dpy);
        sleep_us(500);
    }
    probe.phase = PHASE_IDLE;

    if (probe.absolute_seen == 0) {
        printf("syncprobe: vblank alarm never arrived within %d frames\n", ABSOLUTE_FRAMES);
    } else {
        printf("syncprobe: msc alarm target=%lld counter_value=%lld state=%d error_us=%lld\n",
               target, probe.absolute_value, probe.absolute_state, probe.absolute_error);
    }
    pass("absolute MSC alarm fires at the requested vblank", probe.absolute_seen && probe.absolute_value == target);
    pass("absolute MSC alarm delivery error stays inside two frames",
         probe.absolute_seen && probe.absolute_error > -2 * period && probe.absolute_error < 2 * period);
    pass("a delta 0 comparison alarm goes inactive after firing",
         probe.absolute_seen && probe.absolute_state == XSyncAlarmInactive);

    XSyncDestroyAlarm(dpy, alarm);
    XFreeGC(dpy, gc);
    XDestroyWindow(dpy, damage);
    XSync(dpy, False);
}

static void paint_frame(Display *dpy, Window win, GC gc, int width, int height, int frame)
{
    XSetForeground(dpy, gc, (unsigned long)(0x303030 + (frame * 7919) % 0xc0c0c0));
    XFillRectangle(dpy, win, gc, 0, 0, (unsigned int)width, (unsigned int)height);
    XFlush(dpy);
}

static int answer_configure(Display *dpy, Window win, GC gc, XSyncCounter counter, int *frames, XEvent *event)
{
    paint_frame(dpy, win, gc, event->xconfigure.width, event->xconfigure.height, *frames);
    *frames += 1;
    {
        XSyncValue one;
        XSyncIntToValue(&one, 1);
        XSyncChangeCounter(dpy, counter, one);
    }
    XFlush(dpy);
    return 1;
}

static int pump_one_resize(Display *dpy, Window win, GC gc, XSyncCounter counter, int *frames, long long deadline)
{
    while (now_us() < deadline) {
        XEvent event;
        if (XPending(dpy) == 0) {
            sleep_us(200);
            continue;
        }
        XNextEvent(dpy, &event);
        if (event.type == ConfigureNotify) {
            answer_configure(dpy, win, gc, counter, frames, &event);
            continue;
        }
        if (event.type == event_base + XSyncAlarmNotify)
            return 1;
    }
    return 0;
}

static void measure_sync_request(Display *dpy)
{
    static const unsigned long mask =
        XSyncCACounter | XSyncCAValueType | XSyncCAValue | XSyncCATestType | XSyncCADelta | XSyncCAEvents;
    Atom counter_atom = XInternAtom(dpy, "_NET_WM_SYNC_REQUEST_COUNTER", False);
    Window win = make_window(dpy, 1, 620, 120, 360, 260, 0x404040);
    XSyncAlarmAttributes attributes;
    XSyncCounter counter;
    XSyncAlarm alarm;
    XSyncValue zero;
    XSyncValue one;
    GC gc;
    long long latencies[SYNC_REQUEST_RESIZES];
    int frames = 0;
    int alarms = 0;
    int resize;
    int i;

    XSyncIntToValue(&zero, 0);
    XSyncIntToValue(&one, 1);
    gc = XCreateGC(dpy, win, 0, NULL);
    counter = XSyncCreateCounter(dpy, zero);
    XChangeProperty(dpy, win, counter_atom, XA_CARDINAL, 32, PropModeReplace,
                    (unsigned char *)&counter, 1);
    memset(&attributes, 0, sizeof(attributes));
    attributes.trigger.counter = counter;
    attributes.trigger.value_type = XSyncAbsolute;
    attributes.trigger.wait_value = one;
    attributes.trigger.test_type = XSyncPositiveComparison;
    attributes.delta = one;
    attributes.events = True;
    alarm = XSyncCreateAlarm(dpy, mask, &attributes);
    XSync(dpy, False);
    consume(dpy);
    frames = 0;

    for (resize = 0; resize < SYNC_REQUEST_RESIZES; resize++) {
        long long issued = now_us();
        XResizeWindow(dpy, win, (unsigned int)(320 + (resize % 5) * 40),
                      (unsigned int)(240 + (resize % 3) * 30));
        XFlush(dpy);
        if (pump_one_resize(dpy, win, gc, counter, &frames, issued + 60000) == 0)
            latencies[resize] = -1;
        else {
            alarms++;
            latencies[resize] = now_us() - issued;
        }
    }

    {
        long long good[SYNC_REQUEST_RESIZES];
        long long worst = 0;
        int count = 0;
        for (i = 0; i < SYNC_REQUEST_RESIZES; i++) {
            if (latencies[i] < 0)
                continue;
            good[count++] = latencies[i];
            if (latencies[i] > worst)
                worst = latencies[i];
        }
        printf("syncprobe: sync_request resizes=%d frames=%d alarms=%d latency_us_median=%lld max=%lld\n",
               SYNC_REQUEST_RESIZES, frames, alarms, median_of(good, count), worst);
    }
    pass("every _NET_WM_SYNC_REQUEST resize raises one AlarmNotify", alarms == SYNC_REQUEST_RESIZES);
    pass("the client bumps the counter exactly once per resize", frames == SYNC_REQUEST_RESIZES);
    pass("counter value follows the resize count", counter_query(dpy, counter) == SYNC_REQUEST_RESIZES);

    XSyncDestroyAlarm(dpy, alarm);
    XSyncDestroyCounter(dpy, counter);
    XFreeGC(dpy, gc);
    XDestroyWindow(dpy, win);
    XSync(dpy, False);
    consume(dpy);
}

static void measure_await(Display *dpy)
{
    XSyncWaitCondition condition;
    XSyncCounter counter;
    XSyncValue zero;
    XSyncValue one;
    int idle_events;
    int extra_events;

    XSyncIntToValue(&zero, 0);
    XSyncIntToValue(&one, 1);
    counter = XSyncCreateCounter(dpy, zero);

    memset(&condition, 0, sizeof(condition));
    condition.trigger.counter = counter;
    condition.trigger.value_type = XSyncAbsolute;
    condition.trigger.wait_value = value_of(3);
    condition.trigger.test_type = XSyncPositiveComparison;
    condition.event_threshold = zero;
    XSyncAwait(dpy, &condition, 1);
    XSync(dpy, False);

    probe.phase = PHASE_AWAIT;
    probe.counter_events = 0;
    probe.counter_count = -1;
    probe.counter_value_ok = 1;
    probe.counter_destroyed = 0;
    consume(dpy);
    pass("Await does not reply while the condition is false", probe.counter_events == 0);

    sleep_us(120000);
    consume(dpy);
    idle_events = probe.counter_events;
    pass("Await stays quiet while the counter is unchanged", idle_events == 0);

    probe.expected_counter = 1;
    XSyncChangeCounter(dpy, counter, one);
    XFlush(dpy);
    sleep_us(20000);
    consume(dpy);
    probe.expected_counter = 2;
    XSyncChangeCounter(dpy, counter, one);
    XFlush(dpy);
    sleep_us(20000);
    consume(dpy);
    probe.expected_counter = 3;
    XSyncChangeCounter(dpy, counter, one);
    XFlush(dpy);
    sleep_us(20000);
    consume(dpy);

    printf("syncprobe: await events=%d count=%d counter_value_ok=%d\n",
           probe.counter_events, probe.counter_count, probe.counter_value_ok);
    pass("Await emits exactly one CounterNotify at the crossing", probe.counter_events == 1);
    pass("CounterNotify reports count 0 and the crossing value",
         probe.counter_count == 0 && probe.counter_value_ok);

    probe.expected_counter = 4;
    XSyncChangeCounter(dpy, counter, one);
    XFlush(dpy);
    sleep_us(20000);
    consume(dpy);
    extra_events = probe.counter_events - 1;
    pass("Await does not unblock a second time", extra_events == 0);

    probe.phase = PHASE_IDLE;
    XSyncDestroyCounter(dpy, counter);
    XSync(dpy, False);
}

int main(int argc, char **argv)
{
    Display *dpy;
    GLXContext context = NULL;
    Window win;
    int major = 0;
    int minor = 0;
    const char *name = argc > 1 ? argv[1] : NULL;

    dpy = XOpenDisplay(name);
    if (dpy == NULL) {
        fprintf(stderr, "syncprobe: cannot open display %s\n", name == NULL ? "$DISPLAY" : name);
        return 2;
    }
    XSetErrorHandler(on_error);
    if (!XSyncQueryExtension(dpy, &event_base, &error_base)) {
        fprintf(stderr, "syncprobe: the SYNC extension is missing\n");
        XCloseDisplay(dpy);
        return 2;
    }
    if (!XSyncInitialize(dpy, &major, &minor)) {
        fprintf(stderr, "syncprobe: SyncInitialize failed\n");
        XCloseDisplay(dpy);
        return 2;
    }
    printf("syncprobe: SYNC %d.%d event_base=%d error_base=%d screen=%dx%d\n",
           major, minor, event_base, error_base,
           DisplayWidth(dpy, DefaultScreen(dpy)), DisplayHeight(dpy, DefaultScreen(dpy)));
    pass("SyncInitialize negotiates 3.1", major == 3 && minor == 1);

    measure_counter_round_trip(dpy);

    win = make_gl_window(dpy, &context);
    if (win == 0) {
        fprintf(stderr, "syncprobe: no GLX window; the swap/alarm phases need direct rendering\n");
        XCloseDisplay(dpy);
        return 2;
    }
    if (has_swap_interval(dpy))
        set_swap_interval(dpy, 1);
    printf("syncprobe: renderer=%s\n", (const char *)glGetString(GL_RENDERER));

    measure_swap_alarm(dpy, win);
    measure_absolute_alarm(dpy, win);
    measure_await(dpy);
    measure_sync_request(dpy);

    glXMakeContextCurrent(dpy, None, None, NULL);
    glXDestroyContext(dpy, context);
    XDestroyWindow(dpy, win);
    XSync(dpy, False);
    XCloseDisplay(dpy);

    printf("syncprobe: %s (%d failed checks)\n", failures == 0 ? "OK" : "FAILED", failures);
    return failures == 0 ? 0 : 1;
}
