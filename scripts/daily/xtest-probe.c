/* xtest-probe — synthetic pointer motion, buttons, wheel and keys through the
 * XTEST extension (used for browser scrolling and pointer-driven checks).
 */

#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <X11/Xlib.h>

#include "probe_common.h"

#define XTEST_GET_VERSION 0
#define XTEST_FAKE_INPUT 2

#define FAKE_KEY_PRESS 2
#define FAKE_KEY_RELEASE 3
#define FAKE_BUTTON_PRESS 4
#define FAKE_BUTTON_RELEASE 5
#define FAKE_MOTION 6

static Display *dpy;
static int fd;
static int xtest_major;
static uint32_t root_id;

static void usage(void)
{
    printf("usage: xtest-probe move X Y\n"
           "       xtest-probe click [BUTTON] [X Y]\n"
           "       xtest-probe scroll X Y up|down [COUNT]\n"
           "       xtest-probe key KEYCODE down|up\n");
}

static int fake_input(uint8_t type, uint8_t detail, int16_t x, int16_t y)
{
    probe_request q;
    probe_req_begin(&q, xtest_major, XTEST_FAKE_INPUT);
    q.b[q.n++] = type;
    q.b[q.n++] = detail;
    probe_put16(&q, 0);
    probe_put32(&q, 0);
    probe_put32(&q, root_id);
    probe_put32(&q, 0);
    probe_put32(&q, 0);
    probe_put16(&q, (uint16_t)x);
    probe_put16(&q, (uint16_t)y);
    probe_put32(&q, 0);
    probe_put32(&q, 0);
    return probe_send_request(fd, &q);
}

static int query_version(void)
{
    probe_request q;
    probe_req_begin(&q, xtest_major, XTEST_GET_VERSION);
    q.b[q.n++] = 2;
    q.b[q.n++] = 2;
    probe_put16(&q, 0);
    if (probe_send_request(fd, &q) != 0) return -1;
    size_t length = 0;
    uint8_t *packet = probe_read_packet(fd, 3000, &length);
    if (packet == NULL) return -1;
    int ok = packet[0] == 1 && length >= 32;
    if (ok) {
        if (length >= 36) printf("XTEST version=%u.%u\n", probe_rd16(packet + 32), probe_rd16(packet + 34));
        else printf("XTEST version=%u.%u\n", (unsigned)packet[8], (unsigned)packet[9]);
    }
    free(packet);
    return ok ? 0 : -1;
}

static int open_xtest(void)
{
    dpy = XOpenDisplay(NULL);
    if (dpy == NULL) {
        fprintf(stderr, "xtest-probe: cannot open DISPLAY\n");
        return -1;
    }
    fd = ConnectionNumber(dpy);
    root_id = (uint32_t)DefaultRootWindow(dpy);
    int event = 0, error = 0;
    if (!XQueryExtension(dpy, "XTEST", &xtest_major, &event, &error)) {
        fprintf(stderr, "xtest-probe: the server does not advertise XTEST\n");
        return -1;
    }
    XSync(dpy, False);
    if (query_version() != 0) {
        fprintf(stderr, "xtest-probe: XTestGetVersion failed\n");
        return -1;
    }
    return 0;
}

static int move_pointer(int x, int y)
{
    return fake_input(FAKE_MOTION, 0, (int16_t)x, (int16_t)y);
}

static int tap_button(int button)
{
    if (fake_input(FAKE_BUTTON_PRESS, (uint8_t)button, 0, 0) != 0) return -1;
    probe_sleep_us(30000);
    return fake_input(FAKE_BUTTON_RELEASE, (uint8_t)button, 0, 0);
}

int main(int argc, char **argv)
{
    if (argc < 2) {
        usage();
        return 2;
    }
    if (open_xtest() != 0) return 1;
    int status = 0;
    const char *command = argv[1];
    if (strcmp(command, "move") == 0 && argc >= 4) {
        int x = atoi(argv[2]);
        int y = atoi(argv[3]);
        if (move_pointer(x, y) != 0) status = 1;
        else printf("XTEST move %d %d\n", x, y);
    } else if (strcmp(command, "click") == 0) {
        int button = 1;
        int index = 2;
        if (argc > 2 && argv[2][0] >= '0' && argv[2][0] <= '9') {
            button = atoi(argv[2]);
            index = 3;
        }
        if (argc >= index + 2) {
            if (move_pointer(atoi(argv[index]), atoi(argv[index + 1])) != 0) status = 1;
            probe_sleep_us(40000);
        }
        if (status == 0 && tap_button(button) != 0) status = 1;
        if (status == 0) printf("XTEST click button=%d\n", button);
    } else if (strcmp(command, "scroll") == 0 && argc >= 5) {
        int x = atoi(argv[2]);
        int y = atoi(argv[3]);
        int up = strcmp(argv[4], "up") == 0;
        int count = argc >= 6 ? atoi(argv[5]) : 3;
        if (count < 1) count = 1;
        if (move_pointer(x, y) != 0) status = 1;
        probe_sleep_us(40000);
        for (int i = 0; i < count && status == 0; i++) {
            if (tap_button(up ? 4 : 5) != 0) status = 1;
            probe_sleep_us(30000);
        }
        if (status == 0) printf("XTEST scroll %s count=%d at %d,%d\n", up ? "up" : "down", count, x, y);
    } else if (strcmp(command, "key") == 0 && argc >= 4) {
        int code = atoi(argv[2]);
        int down = strcmp(argv[3], "down") == 0;
        if (fake_input(down ? FAKE_KEY_PRESS : FAKE_KEY_RELEASE, (uint8_t)code, 0, 0) != 0) status = 1;
        else printf("XTEST key %d %s\n", code, down ? "down" : "up");
    } else {
        usage();
        status = 2;
    }
    XFlush(dpy);
    close(fd);
    return status;
}
