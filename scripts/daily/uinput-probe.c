/* uinput-probe — create virtual evdev mouse/keyboard nodes through /dev/uinput.
 *
 *   uinput-probe --seconds N [--hold] [--scroll] [--name PREFIX]
 *
 * Creates a mouse ("<prefix> mouse") with relative axes, buttons and hi-res
 * wheel capabilities plus a keyboard ("<prefix> keyboard"). Injects motion and
 * a click after startup; with --scroll it sends REL_WHEEL_HI_RES/REL_HWHEEL_HI_RES
 * and a legacy REL_WHEEL. With --hold it presses BTN_LEFT and leaves it down
 * until exit, so device removal must release the held button.
 */

#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <fcntl.h>
#include <linux/input.h>
#include <linux/uinput.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>

#include "probe_common.h"

static int emit_event(int fd, int type, int code, int value)
{
    struct input_event ev;
    memset(&ev, 0, sizeof(ev));
    ev.type = (uint16_t)type;
    ev.code = (uint16_t)code;
    ev.value = value;
    ssize_t n = write(fd, &ev, sizeof(ev));
    if (n != (ssize_t)sizeof(ev)) {
        fprintf(stderr, "uinput-probe: write event failed: %s\n", strerror(errno));
        return -1;
    }
    return 0;
}

static int sync_event(int fd)
{
    return emit_event(fd, EV_SYN, SYN_REPORT, 0);
}

static int enable_bits(int fd, int request, const int *codes, int count)
{
    for (int i = 0; i < count; i++) {
        if (ioctl(fd, request, codes[i]) < 0) {
            fprintf(stderr, "uinput-probe: bit ioctl %d code %d failed: %s\n",
                    request, codes[i], strerror(errno));
            return -1;
        }
    }
    return 0;
}

static int setup_device(int fd, const char *name, const int *evs, int nevs,
                        const int *keys, int nkeys, const int *rels, int nrels)
{
    struct uinput_user_dev uidev;
    memset(&uidev, 0, sizeof(uidev));
    snprintf(uidev.name, UINPUT_MAX_NAME_SIZE, "%s", name);
    uidev.id.bustype = BUS_VIRTUAL;
    uidev.id.vendor = 0x1234;
    uidev.id.product = 0x5678;
    uidev.id.version = 1;
    if (write(fd, &uidev, sizeof(uidev)) != (ssize_t)sizeof(uidev)) {
        fprintf(stderr, "uinput-probe: device setup write failed: %s\n", strerror(errno));
        return -1;
    }
    if (enable_bits(fd, UI_SET_EVBIT, evs, nevs) != 0) return -1;
    if (enable_bits(fd, UI_SET_KEYBIT, keys, nkeys) != 0) return -1;
    if (enable_bits(fd, UI_SET_RELBIT, rels, nrels) != 0) return -1;
    if (ioctl(fd, UI_DEV_CREATE) < 0) {
        fprintf(stderr, "uinput-probe: UI_DEV_CREATE failed: %s\n", strerror(errno));
        return -1;
    }
    return 0;
}

int main(int argc, char **argv)
{
    int seconds = 8;
    int hold = 0, scroll = 0, detents = 0;
    const char *prefix = "dominux-uinput";
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--seconds") == 0 && i + 1 < argc) seconds = atoi(argv[++i]);
        else if (strcmp(argv[i], "--hold") == 0) hold = 1;
        else if (strcmp(argv[i], "--scroll") == 0) scroll = 1;
        else if (strcmp(argv[i], "--detents") == 0 && i + 1 < argc) { detents = atoi(argv[++i]); scroll = 1; }
        else if (strcmp(argv[i], "--name") == 0 && i + 1 < argc) prefix = argv[++i];
    }
    int mouse = open("/dev/uinput", O_WRONLY | O_NONBLOCK);
    int kbd = open("/dev/uinput", O_WRONLY | O_NONBLOCK);
    if (mouse < 0 || kbd < 0) {
        fprintf(stderr, "uinput-probe: cannot open /dev/uinput: %s\n", strerror(errno));
        return 77;
    }
    char mouse_name[128], kbd_name[128];
    snprintf(mouse_name, sizeof(mouse_name), "%s mouse", prefix);
    snprintf(kbd_name, sizeof(kbd_name), "%s keyboard", prefix);

    static const int mouse_evs[] = { EV_SYN, EV_KEY, EV_REL };
    static const int mouse_keys[] = { BTN_LEFT, BTN_RIGHT, BTN_MIDDLE };
    static const int rels[] = { REL_X, REL_Y, REL_WHEEL, REL_WHEEL_HI_RES, REL_HWHEEL, REL_HWHEEL_HI_RES };
    if (setup_device(mouse, mouse_name, mouse_evs, 3, mouse_keys, 3, rels, 6) != 0) return 1;

    static const int kbd_evs[] = { EV_SYN, EV_KEY };
    static const int kbd_keys[] = { KEY_A, KEY_B, KEY_ENTER, KEY_ESC, KEY_LEFTSHIFT };
    if (setup_device(kbd, kbd_name, kbd_evs, 2, kbd_keys, 5, NULL, 0) != 0) return 1;

    printf("UINPUT created mouse=\"%s\" keyboard=\"%s\" seconds=%d hold=%d scroll=%d\n",
           mouse_name, kbd_name, seconds, hold, scroll);
    fflush(stdout);

    uint64_t started_ms = probe_now_ms();
    probe_sleep_us(3000000);

    emit_event(mouse, EV_REL, REL_X, 12);
    emit_event(mouse, EV_REL, REL_Y, -7);
    sync_event(mouse);
    probe_sleep_us(150000);

    emit_event(kbd, EV_KEY, KEY_A, 1);
    sync_event(kbd);
    probe_sleep_us(100000);
    emit_event(kbd, EV_KEY, KEY_A, 0);
    sync_event(kbd);
    probe_sleep_us(150000);

    emit_event(mouse, EV_KEY, BTN_LEFT, 1);
    sync_event(mouse);
    probe_sleep_us(100000);
    if (!hold) {
        emit_event(mouse, EV_KEY, BTN_LEFT, 0);
        sync_event(mouse);
    }

    if (scroll && detents > 0) {
        probe_sleep_us(150000);
        for (int i = 0; i < detents; i++) {
            emit_event(mouse, EV_REL, REL_WHEEL_HI_RES, 120);
            sync_event(mouse);
            probe_sleep_us(60000);
        }
    } else if (scroll) {
        probe_sleep_us(150000);
        for (int i = 0; i < 3; i++) {
            emit_event(mouse, EV_REL, REL_WHEEL_HI_RES, 40);
            sync_event(mouse);
            probe_sleep_us(120000);
        }
        emit_event(mouse, EV_REL, REL_WHEEL, 1);
        sync_event(mouse);
        probe_sleep_us(120000);
        emit_event(mouse, EV_REL, REL_HWHEEL_HI_RES, 120);
        sync_event(mouse);
        probe_sleep_us(120000);
    }

    int64_t remaining_ms = (int64_t)seconds * 1000 - (int64_t)(probe_now_ms() - started_ms);
    if (remaining_ms > 0) probe_sleep_us((uint64_t)remaining_ms * 1000u);

    ioctl(mouse, UI_DEV_DESTROY);
    ioctl(kbd, UI_DEV_DESTROY);
    close(mouse);
    close(kbd);
    printf("UINPUT destroyed mouse=\"%s\" keyboard=\"%s\"\n", mouse_name, kbd_name);
    fflush(stdout);
    return 0;
}
