/* xi2-probe — XI2 device model, hierarchy/hotplug events, scroll valuators.
 *
 *   xi2-probe devices [--expect-master 2 3] [--no-scroll 2 4]
 *   xi2-probe monitor --seconds N [--device ID]
 *   xi2-probe query ID
 *
 * Uses libXi (XInput2) with a custom X error handler so unknown device ids
 * report the extension BadDevice minor code instead of aborting.
 */

#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <X11/Xlib.h>
#include <X11/extensions/XInput2.h>

#include "probe_common.h"

static int failures;
static int last_error_code;
static unsigned long last_error_resource;

static void check(int ok, const char *what)
{
    printf("%s: %s\n", ok ? "PASS" : "FAIL", what);
    if (!ok) failures++;
}

static int error_handler(Display *dpy, XErrorEvent *ev)
{
    (void)dpy;
    last_error_code = ev->error_code;
    last_error_resource = ev->resourceid;
    return 0;
}

static const char *use_name(int use)
{
    switch (use) {
    case XIMasterPointer: return "MasterPointer";
    case XIMasterKeyboard: return "MasterKeyboard";
    case XISlavePointer: return "SlavePointer";
    case XISlaveKeyboard: return "SlaveKeyboard";
    case XIFloatingSlave: return "FloatingSlave";
    default: return "?";
    }
}

static int has_scroll_class(const XIDeviceInfo *info)
{
    for (int i = 0; i < info->num_classes; i++) {
        if (info->classes[i]->type == XIScrollClass) return 1;
    }
    return 0;
}

static int has_touch_class(const XIDeviceInfo *info)
{
    for (int i = 0; i < info->num_classes; i++) {
        if (info->classes[i]->type == XITouchClass) return 1;
    }
    return 0;
}

static int has_gesture_class(const XIDeviceInfo *info)
{
    for (int i = 0; i < info->num_classes; i++) {
        if (info->classes[i]->type == XIGestureClass) return 1;
    }
    return 0;
}

static void print_classes(const XIDeviceInfo *info)
{
    int keys = 0, buttons = 0, valuators = 0, scrolls = 0, touch = 0, gesture = 0;
    for (int i = 0; i < info->num_classes; i++) {
        const XIAnyClassInfo *cls = info->classes[i];
        if (cls->type == XIKeyClass) {
            keys += ((const XIKeyClassInfo *)cls)->num_keycodes;
            printf("  class key sourceid=%d keys=%d\n",
                   cls->sourceid, ((const XIKeyClassInfo *)cls)->num_keycodes);
        } else if (cls->type == XIButtonClass) {
            const XIButtonClassInfo *b = (const XIButtonClassInfo *)cls;
            buttons = b->num_buttons;
            printf("  class button sourceid=%d buttons=%d\n", cls->sourceid, b->num_buttons);
        } else if (cls->type == XIValuatorClass) {
            const XIValuatorClassInfo *v = (const XIValuatorClassInfo *)cls;
            valuators++;
            printf("  class valuator sourceid=%d number=%d min=%.3f max=%.3f mode=%d\n",
                   cls->sourceid, v->number, v->min, v->max, v->mode);
        } else if (cls->type == XIScrollClass) {
            const XIScrollClassInfo *s = (const XIScrollClassInfo *)cls;
            scrolls++;
            printf("  class scroll sourceid=%d number=%d type=%s flags=0x%x increment=%.8f\n",
                   cls->sourceid, s->number,
                   s->scroll_type == XIScrollTypeVertical ? "vertical" :
                   s->scroll_type == XIScrollTypeHorizontal ? "horizontal" : "?",
                   s->flags, s->increment);
        } else if (cls->type == XITouchClass) {
            const XITouchClassInfo *t = (const XITouchClassInfo *)cls;
            touch++;
            printf("  class touch sourceid=%d mode=%d touches=%d\n",
                   cls->sourceid, t->mode, t->num_touches);
        } else if (cls->type == XIGestureClass) {
            const XIGestureClassInfo *g = (const XIGestureClassInfo *)cls;
            gesture++;
            printf("  class gesture sourceid=%d touches=%d\n",
                   cls->sourceid, g->num_touches);
        } else {
            printf("  class type=%d sourceid=%d\n", cls->type, cls->sourceid);
        }
    }
    if (keys + buttons + valuators + scrolls + touch + gesture == 0)
        printf("  (no classes)\n");
}

static int cmd_devices(Display *dpy, int argc, char **argv)
{
    int expect_master[8] = {2, 3};
    int n_master = 2;
    int no_scroll[8] = {2, 4};
    int n_no_scroll = 2;
    for (int i = 0; i < argc; i++) {
        if (strcmp(argv[i], "--expect-master") == 0 && i + 1 < argc) {
            n_master = 0;
            while (i + 1 < argc && argv[i + 1][0] != '-' && n_master < 8)
                expect_master[n_master++] = atoi(argv[++i]);
        } else if (strcmp(argv[i], "--no-scroll") == 0 && i + 1 < argc) {
            n_no_scroll = 0;
            while (i + 1 < argc && argv[i + 1][0] != '-' && n_no_scroll < 8)
                no_scroll[n_no_scroll++] = atoi(argv[++i]);
        }
    }
    int ndevices = 0;
    XIDeviceInfo *info = XIQueryDevice(dpy, XIAllDevices, &ndevices);
    if (info == NULL) {
        fprintf(stderr, "xi2-probe: XIQueryDevice(XIAllDevices) failed\n");
        return 1;
    }
    int slave_pointer = 0, slave_keyboard = 0, real_wheel = 0;
    printf("devices count=%d\n", ndevices);
    for (int i = 0; i < ndevices; i++) {
        const XIDeviceInfo *d = &info[i];
        printf("device id=%d use=%s attachment=%d enabled=%d name=\"%s\" scroll=%d touch=%d gesture=%d\n",
               d->deviceid, use_name(d->use), d->attachment, d->enabled, d->name,
               has_scroll_class(d), has_touch_class(d), has_gesture_class(d));
        print_classes(d);
        for (int m = 0; m < n_master; m++) {
            if (d->deviceid == expect_master[m])
                check(d->use == XIMasterPointer || d->use == XIMasterKeyboard,
                      "core master device present");
        }
        if (d->use == XISlavePointer && d->deviceid >= 6) slave_pointer++;
        if (d->use == XISlaveKeyboard && d->deviceid >= 6) slave_keyboard++;
        for (int n = 0; n < n_no_scroll; n++) {
            if (d->deviceid == no_scroll[n]) {
                char label[128];
                snprintf(label, sizeof(label), "synthetic pointer id=%d has no Scroll class", d->deviceid);
                check(!has_scroll_class(d), label);
            }
        }
        if (d->deviceid >= 6 && d->use == XISlavePointer && has_scroll_class(d)) real_wheel++;
    }
    check(slave_pointer > 0, "at least one real slave pointer id>=6");
    check(slave_keyboard > 0, "at least one real slave keyboard id>=6");
    check(real_wheel > 0, "at least one real pointer carries a Scroll class");
    XIFreeDeviceInfo(info);
    int first_error = 0, first_event = 0, ext_opcode = 0;
    XQueryExtension(dpy, "XInputExtension", &ext_opcode, &first_event, &first_error);
    last_error_code = -1;
    last_error_resource = 0;
    int ninfo = 0;
    XIDeviceInfo *unknown = XIQueryDevice(dpy, 99, &ninfo);
    XSync(dpy, False);
    if (unknown != NULL) XIFreeDeviceInfo(unknown);
    printf("unknown-id 99: returned=%s error_code=%d expected=%d resource=%lu\n",
           unknown == NULL ? "NULL" : "non-NULL", last_error_code, first_error, last_error_resource);
    check(unknown == NULL, "XIQueryDevice(99) returns no device");
    check(last_error_code == first_error, "XIQueryDevice(99) raises XInput BadDevice");
    return failures == 0 ? 0 : 1;
}

static int cmd_query(Display *dpy, int id)
{
    int ndevices = 0;
    last_error_code = -1;
    XIDeviceInfo *info = XIQueryDevice(dpy, id, &ndevices);
    XSync(dpy, False);
    if (info == NULL) {
        printf("query id=%d: error_code=%d\n", id, last_error_code);
        return last_error_code >= 0 ? 0 : 1;
    }
    printf("query id=%d: count=%d use=%s attachment=%d name=\"%s\" scroll=%d touch=%d gesture=%d\n",
           id, ndevices, use_name(info[0].use), info[0].attachment, info[0].name,
           has_scroll_class(&info[0]), has_touch_class(&info[0]), has_gesture_class(&info[0]));
    print_classes(&info[0]);
    XIFreeDeviceInfo(info);
    return 0;
}

static const char *ev_name(int type)
{
    switch (type) {
    case XI_DeviceChanged: return "DeviceChanged";
    case XI_KeyPress: return "KeyPress";
    case XI_KeyRelease: return "KeyRelease";
    case XI_ButtonPress: return "ButtonPress";
    case XI_ButtonRelease: return "ButtonRelease";
    case XI_Motion: return "Motion";
    case XI_Enter: return "Enter";
    case XI_Leave: return "Leave";
    case XI_FocusIn: return "FocusIn";
    case XI_FocusOut: return "FocusOut";
    case XI_HierarchyChanged: return "HierarchyChanged";
    case XI_PropertyEvent: return "PropertyEvent";
    case XI_RawMotion: return "RawMotion";
    case XI_RawButtonPress: return "RawButtonPress";
    case XI_RawButtonRelease: return "RawButtonRelease";
    case XI_RawKeyPress: return "RawKeyPress";
    case XI_RawKeyRelease: return "RawKeyRelease";
    default: return "?";
    }
}


static int cmd_monitor(Display *dpy, int seconds, int filter_device)
{
    int opcode = 0, event_base = 0, error_base = 0;
    XQueryExtension(dpy, "XInputExtension", &opcode, &error_base, &event_base);
    int major = 2, minor = 2;
    XIQueryVersion(dpy, &major, &minor);
    printf("monitor: XI %d.%d seconds=%d device=%d\n", major, minor, seconds, filter_device);
    unsigned char mask[XIMaskLen(XI_LASTEVENT)];
    memset(mask, 0, sizeof(mask));
    XISetMask(mask, XI_HierarchyChanged);
    XISetMask(mask, XI_DeviceChanged);
    XISetMask(mask, XI_ButtonPress);
    XISetMask(mask, XI_ButtonRelease);
    XISetMask(mask, XI_Motion);
    XISetMask(mask, XI_RawMotion);
    XISetMask(mask, XI_RawButtonPress);
    XISetMask(mask, XI_RawButtonRelease);
    XISetMask(mask, XI_RawKeyPress);
    XISetMask(mask, XI_RawKeyRelease);
    XISetMask(mask, XI_PropertyEvent);
    XISetMask(mask, XI_KeyPress);
    XISetMask(mask, XI_KeyRelease);
    XIEventMask evmask;
    evmask.deviceid = filter_device >= 0 ? filter_device : XIAllDevices;
    evmask.mask_len = sizeof(mask);
    evmask.mask = mask;
    XISelectEvents(dpy, DefaultRootWindow(dpy), &evmask, 1);
    XSync(dpy, False);
    uint64_t deadline = probe_now_ms() + (uint64_t)seconds * 1000u;
    while (probe_now_ms() < deadline) {
        while (XPending(dpy) > 0) {
            XEvent ev;
            XNextEvent(dpy, &ev);
            if (ev.xcookie.type != GenericEvent || !XGetEventData(dpy, &ev.xcookie)) continue;
            XIEvent *xi = (XIEvent *)ev.xcookie.data;
            int type = xi->evtype;
            if (type == XI_HierarchyChanged) {
                XIHierarchyEvent *he = (XIHierarchyEvent *)xi;
                printf("XI HierarchyChanged time=%lu flags=0x%x n=%d",
                       he->time, (unsigned)he->flags, he->num_info);
                for (int i = 0; i < he->num_info; i++)
                    printf(" [id=%d attach=%d use=%d enabled=%d flags=0x%x]",
                           he->info[i].deviceid, he->info[i].attachment, he->info[i].use,
                           he->info[i].enabled, he->info[i].flags);
                printf("\n");
            } else if (type == XI_DeviceChanged) {
                XIDeviceChangedEvent *dc = (XIDeviceChangedEvent *)xi;
                printf("XI DeviceChanged deviceid=%d sourceid=%d reason=%d classes=%d\n",
                       dc->deviceid, dc->sourceid, dc->reason, dc->num_classes);
            } else if (type == XI_Motion) {
                XIDeviceEvent *de = (XIDeviceEvent *)xi;
                printf("XI Motion deviceid=%d sourceid=%d detail=%d evtype=%d",
                       de->deviceid, de->sourceid, de->detail, type);
                if (de->buttons.mask_len > 0) {
                    printf(" buttons=");
                    for (int b = 0; b < de->buttons.mask_len * 8; b++)
                        if (XIMaskIsSet(de->buttons.mask, b)) printf("%d,", b);
                }
                if (de->valuators.mask_len > 0) {
                    printf(" valuators=");
                    int n = 0;
                    for (int b = 0; b < de->valuators.mask_len * 8; b++) {
                        if (!XIMaskIsSet(de->valuators.mask, b)) continue;
                        double value = de->valuators.values ? de->valuators.values[n] : 0.0;
                        printf("%s%d:%.4f", n > 0 ? "," : "", b, value);
                        n++;
                    }
                }
                printf(" root=(%.1f,%.1f)\n", de->root_x, de->root_y);
            } else if (type == XI_ButtonPress || type == XI_ButtonRelease) {
                XIDeviceEvent *de = (XIDeviceEvent *)xi;
                printf("XI %s deviceid=%d sourceid=%d button=%d\n",
                       type == XI_ButtonPress ? "ButtonPress" : "ButtonRelease",
                       de->deviceid, de->sourceid, de->detail);
            } else if (type == XI_RawMotion) {
                XIRawEvent *raw = (XIRawEvent *)xi;
                printf("XI RawMotion deviceid=%d sourceid=%d detail=%d valuators=",
                       raw->deviceid, raw->sourceid, raw->detail);
                int n = 0;
                for (int b = 0; b < raw->valuators.mask_len * 8; b++) {
                    if (!XIMaskIsSet(raw->valuators.mask, b)) continue;
                    if (raw->valuators.values) printf("%s%d:%.4f", n > 0 ? "," : "", b, raw->valuators.values[n]);
                    n++;
                }
                printf("\n");
            } else if (type == XI_RawButtonPress || type == XI_RawButtonRelease) {
                XIRawEvent *raw = (XIRawEvent *)xi;
                printf("XI %s deviceid=%d sourceid=%d detail=%d\n",
                       type == XI_RawButtonPress ? "RawButtonPress" : "RawButtonRelease",
                       raw->deviceid, raw->sourceid, raw->detail);
            } else if (type == XI_RawKeyPress || type == XI_RawKeyRelease) {
                XIRawEvent *raw = (XIRawEvent *)xi;
                printf("XI %s deviceid=%d sourceid=%d detail=%d\n",
                       type == XI_RawKeyPress ? "RawKeyPress" : "RawKeyRelease",
                       raw->deviceid, raw->sourceid, raw->detail);
            } else if (type == XI_PropertyEvent) {
                XIPropertyEvent *pe = (XIPropertyEvent *)xi;
                printf("XI PropertyEvent deviceid=%d property=%lu what=%d\n",
                       pe->deviceid, pe->property, pe->what);
            } else if (type == XI_KeyPress || type == XI_KeyRelease) {
                XIDeviceEvent *de = (XIDeviceEvent *)xi;
                printf("XI %s deviceid=%d sourceid=%d keycode=%d\n",
                       ev_name(type), de->deviceid, de->sourceid, de->detail);
            }
            fflush(stdout);
            XFreeEventData(dpy, &ev.xcookie);
        }
        probe_sleep_us(2000);
    }
    return 0;
}

int main(int argc, char **argv)
{
    const char *mode = argc > 1 ? argv[1] : "devices";
    Display *dpy = XOpenDisplay(NULL);
    if (dpy == NULL) {
        fprintf(stderr, "xi2-probe: cannot open DISPLAY\n");
        return 1;
    }
    XSetErrorHandler(error_handler);
    int status = 0;
    if (strcmp(mode, "devices") == 0) {
        status = cmd_devices(dpy, argc - 2, argv + 2);
    } else if (strcmp(mode, "query") == 0) {
        status = argc > 2 ? cmd_query(dpy, atoi(argv[2])) : 1;
    } else if (strcmp(mode, "monitor") == 0) {
        int seconds = 5;
        int device = -1;
        for (int i = 2; i < argc; i++) {
            if (strcmp(argv[i], "--seconds") == 0 && i + 1 < argc) seconds = atoi(argv[++i]);
            else if (strcmp(argv[i], "--device") == 0 && i + 1 < argc) device = atoi(argv[++i]);
        }
        status = cmd_monitor(dpy, seconds, device);
    } else {
        fprintf(stderr, "usage: xi2-probe devices|query ID|monitor [--seconds N] [--device ID]\n");
        status = 1;
    }
    XCloseDisplay(dpy);
    return status;
}
