/* fence-probe — DRI3 xshmfence pages and PresentPixmap wait/idle fences.
 *
 * 1. A shared-memory fence page starts at 0 and is imported with DRI3
 *    FenceFromFD. A PresentPixmap carries it as wait_fence: no completion may
 *    arrive before the page advances, and one must arrive after it advances.
 * 2. A second fence page is exported as PresentPixmap idle_fence. The server
 *    triggers it when the pixmap is reusable and sends PresentIdleNotify with
 *    that fence id.
 */

#define _GNU_SOURCE
#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

#include "probe_common.h"
#include "probe_x11.h"

#define DRI3_QUERY_VERSION 0
#define DRI3_PIXMAP_FROM_BUFFER 2
#define DRI3_FENCE_FROM_FD 4

#define PRESENT_QUERY_VERSION 0
#define PRESENT_PIXMAP 1
#define PRESENT_NOTIFY_MSC 2
#define PRESENT_SELECT_INPUT 3

#define MASK_COMPLETE 2
#define MASK_IDLE 4
#define KIND_PIXMAP 0
#define KIND_NOTIFY_MSC 1

#define EVENT_COMPLETE 1
#define EVENT_IDLE 2
#define EVENT_TIMEOUT_MS 4000

typedef struct {
    Display *dpy;
    int fd;
    Window root;
    int width;
    int height;
    int present;
    int dri3;
    int errors;
} client;

typedef struct {
    int kind;
    uint32_t eid;
    uint32_t window;
    uint32_t serial;
    uint32_t pixmap;
    uint32_t idle_fence;
    uint16_t complete_kind;
    uint16_t mode;
    uint64_t ust;
    uint64_t msc;
    uint64_t arrival;
} present_event;

typedef struct {
    int fd;
    uint32_t *page;
    size_t size;
} fence_page;

static int on_x_error(Display *dpy, XErrorEvent *event)
{
    (void)dpy;
    (void)event;
    return 0;
}

static int create_fence_page(fence_page *page, const char *name)
{
    memset(page, 0, sizeof(*page));
    page->size = 4096;
    page->fd = (int)memfd_create(name, MFD_CLOEXEC);
    if (page->fd < 0) {
        perror("fence-probe: memfd_create");
        return -1;
    }
    if (ftruncate(page->fd, (off_t)page->size) != 0) {
        perror("fence-probe: ftruncate");
        close(page->fd);
        return -1;
    }
    void *mapped = mmap(NULL, page->size, PROT_READ | PROT_WRITE, MAP_SHARED, page->fd, 0);
    if (mapped == MAP_FAILED) {
        perror("fence-probe: mmap fence page");
        close(page->fd);
        return -1;
    }
    page->page = mapped;
    *page->page = 0;
    return 0;
}

static void destroy_fence_page(fence_page *page)
{
    if (page->page != NULL) munmap(page->page, page->size);
    if (page->fd >= 0) close(page->fd);
    page->page = NULL;
    page->fd = -1;
}

static int query_present_version(client *c)
{
    probe_request q;
    probe_req_begin(&q, c->present, PRESENT_QUERY_VERSION);
    probe_put32(&q, 1);
    probe_put32(&q, 4);
    if (probe_send_request(c->fd, &q) != 0) return -1;
    size_t length = 0;
    uint8_t *packet = probe_read_packet(c->fd, EVENT_TIMEOUT_MS, &length);
    if (packet == NULL) return -1;
    int ok = packet[0] == 1 && length >= 32;
    if (!ok) fprintf(stderr, "fence-probe: Present QueryVersion failed\n");
    free(packet);
    return ok ? 0 : -1;
}

static int query_dri3_version(client *c)
{
    probe_request q;
    probe_req_begin(&q, c->dri3, DRI3_QUERY_VERSION);
    probe_put32(&q, 1);
    probe_put32(&q, 4);
    if (probe_send_request(c->fd, &q) != 0) return -1;
    size_t length = 0;
    uint8_t *packet = probe_read_packet(c->fd, EVENT_TIMEOUT_MS, &length);
    if (packet == NULL) return -1;
    int ok = packet[0] == 1 && length >= 32;
    if (!ok) fprintf(stderr, "fence-probe: DRI3 QueryVersion failed\n");
    free(packet);
    return ok ? 0 : -1;
}

static int present_select(client *c, uint32_t eid, uint32_t window, uint32_t mask)
{
    probe_request q;
    probe_req_begin(&q, c->present, PRESENT_SELECT_INPUT);
    probe_put32(&q, eid);
    probe_put32(&q, window);
    probe_put32(&q, mask);
    return probe_send_request(c->fd, &q);
}

static int present_pixmap_fences(client *c, uint32_t window, uint32_t pixmap, uint32_t serial,
                                 uint32_t wait_fence, uint32_t idle_fence)
{
    probe_request q;
    probe_req_begin(&q, c->present, PRESENT_PIXMAP);
    probe_put32(&q, window);
    probe_put32(&q, pixmap);
    probe_put32(&q, serial);
    probe_put32(&q, 0);
    probe_put32(&q, 0);
    probe_put16(&q, 0);
    probe_put16(&q, 0);
    probe_put32(&q, 0);
    probe_put32(&q, wait_fence);
    probe_put32(&q, idle_fence);
    probe_put32(&q, 0);
    probe_put32(&q, 0);
    probe_put64(&q, 0);
    probe_put64(&q, 0);
    probe_put64(&q, 0);
    return probe_send_request(c->fd, &q);
}

static int dri3_fence_from_fd(client *c, uint32_t drawable, uint32_t fence, int pass_fd)
{
    probe_request q;
    probe_req_begin(&q, c->dri3, DRI3_FENCE_FROM_FD);
    probe_put32(&q, drawable);
    probe_put32(&q, fence);
    q.b[q.n++] = 0;
    q.b[q.n++] = 0;
    q.b[q.n++] = 0;
    q.b[q.n++] = 0;
    return probe_send_with_fd(c->fd, &q, pass_fd);
}

static int parse_present_event(const uint8_t *packet, size_t length, int major, present_event *out)
{
    if (length < 32 || packet[0] != 35 || packet[1] != (uint8_t)major) return -1;
    uint16_t evtype = probe_rd16(packet + 8);
    memset(out, 0, sizeof(*out));
    if (evtype == 1 && length >= 40) {
        out->kind = EVENT_COMPLETE;
        out->complete_kind = packet[10];
        out->mode = packet[11];
        out->eid = probe_rd32(packet + 12);
        out->window = probe_rd32(packet + 16);
        out->serial = probe_rd32(packet + 20);
        out->ust = probe_rd64(packet + 24);
        out->msc = probe_rd64(packet + 32);
        out->arrival = probe_now_us();
        return 0;
    }
    if (evtype == 2 && length >= 32) {
        out->kind = EVENT_IDLE;
        out->eid = probe_rd32(packet + 12);
        out->window = probe_rd32(packet + 16);
        out->serial = probe_rd32(packet + 20);
        out->pixmap = probe_rd32(packet + 24);
        out->idle_fence = probe_rd32(packet + 28);
        out->arrival = probe_now_us();
        return 0;
    }
    return -1;
}

static int drain_events(client *c, int timeout_ms, present_event *first, int *have_first)
{
    uint64_t deadline = probe_now_ms() + (uint64_t)(timeout_ms > 0 ? timeout_ms : 0);
    int seen = 0;
    for (;;) {
        uint64_t now = probe_now_ms();
        int remaining = (int)(deadline > now ? deadline - now : 0);
        size_t length = 0;
        uint8_t *packet = probe_read_packet(c->fd, remaining, &length);
        if (packet == NULL) break;
        if (packet[0] == 0) {
            fprintf(stderr, "fence-probe: server error %d seq=%u\n", packet[1], probe_rd16(packet + 2));
            free(packet);
            return -1;
        }
        present_event ev;
        if (parse_present_event(packet, length, c->present, &ev) == 0) {
            if (have_first != NULL && *have_first == 0) {
                *first = ev;
                *have_first = 1;
            }
            seen++;
        }
        free(packet);
        if (probe_now_ms() >= deadline) break;
    }
    return seen;
}

static int wait_for_events(client *c, int timeout_ms, int want_complete, int want_idle,
                           present_event *complete, present_event *idle)
{
    uint64_t deadline = probe_now_ms() + (uint64_t)timeout_ms;
    int got_complete = 0;
    int got_idle = 0;
    while (!(got_complete >= want_complete && got_idle >= want_idle)) {
        uint64_t now = probe_now_ms();
        if (now >= deadline) break;
        int remaining = (int)(deadline - now);
        size_t length = 0;
        uint8_t *packet = probe_read_packet(c->fd, remaining, &length);
        if (packet == NULL) break;
        if (packet[0] == 0) {
            fprintf(stderr, "fence-probe: server error %d seq=%u\n", packet[1], probe_rd16(packet + 2));
            free(packet);
            return -1;
        }
        present_event ev;
        if (parse_present_event(packet, length, c->present, &ev) == 0) {
            if (ev.kind == EVENT_COMPLETE) {
                if (got_complete == 0 || want_complete > 1) *complete = ev;
                got_complete++;
            } else if (ev.kind == EVENT_IDLE) {
                if (got_idle == 0 || want_idle > 1) *idle = ev;
                got_idle++;
            }
        }
        free(packet);
    }
    if (got_complete < want_complete || got_idle < want_idle) {
        fprintf(stderr, "fence-probe: timeout (complete=%d/%d idle=%d/%d)\n",
                got_complete, want_complete, got_idle, want_idle);
        return -1;
    }
    return 0;
}

static int open_client(client *c)
{
    memset(c, 0, sizeof(*c));
    c->dpy = XOpenDisplay(NULL);
    if (c->dpy == NULL) {
        fprintf(stderr, "fence-probe: cannot open DISPLAY\n");
        return -1;
    }
    c->fd = ConnectionNumber(c->dpy);
    c->root = DefaultRootWindow(c->dpy);
    c->width = DisplayWidth(c->dpy, DefaultScreen(c->dpy));
    c->height = DisplayHeight(c->dpy, DefaultScreen(c->dpy));
    int event = 0, error = 0;
    if (!XQueryExtension(c->dpy, "Present", &c->present, &event, &error)) c->present = -1;
    if (!XQueryExtension(c->dpy, "DRI3", &c->dri3, &event, &error)) c->dri3 = -1;
    XSetErrorHandler(on_x_error);
    XSync(c->dpy, False);
    return 0;
}

static int test_wait_fence(client *c, uint32_t eid, uint32_t fence_id)
{
    Window window = XCreateSimpleWindow(c->dpy, c->root, 40, 40, 320, 240, 0, 0, 0);
    Pixmap pixmap = XCreatePixmap(c->dpy, c->root, 320, 240, 24);
    GC gc = XCreateGC(c->dpy, pixmap, 0, NULL);
    XSetForeground(c->dpy, gc, 0x3366cc);
    XFillRectangle(c->dpy, pixmap, gc, 0, 0, 320, 240);
    XMapWindow(c->dpy, window);
    XFlush(c->dpy);
    if (present_select(c, eid, (uint32_t)window, MASK_COMPLETE) != 0) return -1;

    fence_page page;
    if (create_fence_page(&page, "dominux-wait-fence") != 0) return -1;
    *page.page = 0;
    if (dri3_fence_from_fd(c, (uint32_t)window, fence_id, page.fd) != 0) {
        fprintf(stderr, "fence-probe: FenceFromFD send failed\n");
        destroy_fence_page(&page);
        return -1;
    }
    if (present_pixmap_fences(c, (uint32_t)window, (uint32_t)pixmap, 1, fence_id, 0) != 0) {
        fprintf(stderr, "fence-probe: PresentPixmap send failed\n");
        destroy_fence_page(&page);
        return -1;
    }

    present_event early;
    int have_early = 0;
    int seen = drain_events(c, 100, &early, &have_early);
    if (seen < 0) {
        destroy_fence_page(&page);
        return -1;
    }
    int early_complete = 0;
    if (have_early != 0 && early.kind == EVENT_COMPLETE && early.complete_kind == KIND_PIXMAP) early_complete = 1;
    if (early_complete) {
        printf("FAIL: PresentPixmap completed before wait_fence advanced (msc=%llu)\n",
               (unsigned long long)early.msc);
        destroy_fence_page(&page);
        return 1;
    }

    uint64_t signalled_at = probe_now_us();
    *page.page = 1;
    __sync_synchronize();

    present_event done;
    if (wait_for_events(c, 3000, 1, 0, &done, NULL) != 0) {
        printf("FAIL: PresentPixmap did not complete after wait_fence advanced\n");
        destroy_fence_page(&page);
        return 1;
    }
    if (done.complete_kind != KIND_PIXMAP) {
        printf("FAIL: expected a Pixmap completion, got kind=%u\n", (unsigned)done.complete_kind);
        destroy_fence_page(&page);
        return 1;
    }
    double latency_ms = (double)(done.arrival - signalled_at) / 1000.0;
    printf("FENCE wait-fence ok signal_to_complete_ms=%.1f msc=%llu mode=%u early_complete=%d\n",
           latency_ms, (unsigned long long)done.msc, (unsigned)done.mode, early_complete);
    int result = 0;
    if (latency_ms > 500.0) {
        printf("FAIL: completion arrived %.1fms after the fence advanced (server FENCE_WAIT_MS is 250ms)\n",
               latency_ms);
        result = 1;
    }
    XFreeGC(c->dpy, gc);
    XFreePixmap(c->dpy, pixmap);
    XDestroyWindow(c->dpy, window);
    XFlush(c->dpy);
    destroy_fence_page(&page);
    return result;
}

static int test_idle_fence(client *c, uint32_t eid, uint32_t fence_id)
{
    Window window = XCreateSimpleWindow(c->dpy, c->root, 40, 40, 320, 240, 0, 0, 0);
    Pixmap pixmap = XCreatePixmap(c->dpy, c->root, 320, 240, 24);
    GC gc = XCreateGC(c->dpy, pixmap, 0, NULL);
    XSetForeground(c->dpy, gc, 0xcc6633);
    XFillRectangle(c->dpy, pixmap, gc, 0, 0, 320, 240);
    XMapWindow(c->dpy, window);
    XFlush(c->dpy);
    if (present_select(c, eid, (uint32_t)window, MASK_COMPLETE | MASK_IDLE) != 0) return -1;

    fence_page page;
    if (create_fence_page(&page, "dominux-idle-fence") != 0) return -1;
    *page.page = 0;
    if (dri3_fence_from_fd(c, (uint32_t)window, fence_id, page.fd) != 0) {
        fprintf(stderr, "fence-probe: FenceFromFD send failed\n");
        destroy_fence_page(&page);
        return -1;
    }
    if (present_pixmap_fences(c, (uint32_t)window, (uint32_t)pixmap, 2, 0, fence_id) != 0) {
        fprintf(stderr, "fence-probe: PresentPixmap send failed\n");
        destroy_fence_page(&page);
        return -1;
    }

    present_event complete;
    present_event idle;
    memset(&complete, 0, sizeof(complete));
    memset(&idle, 0, sizeof(idle));
    if (wait_for_events(c, 4000, 1, 1, &complete, &idle) != 0) {
        printf("FAIL: idle fence present did not produce CompleteNotify + IdleNotify\n");
        destroy_fence_page(&page);
        return 1;
    }
    int result = 0;
    if (complete.complete_kind != KIND_PIXMAP) {
        printf("FAIL: unexpected complete kind=%u\n", (unsigned)complete.complete_kind);
        result = 1;
    }
    if (idle.pixmap != (uint32_t)pixmap) {
        printf("FAIL: IdleNotify pixmap=0x%x, wanted 0x%x\n", idle.pixmap, (unsigned)pixmap);
        result = 1;
    }
    if (idle.idle_fence != fence_id) {
        printf("FAIL: IdleNotify idle_fence=0x%x, wanted 0x%x\n", idle.idle_fence, fence_id);
        result = 1;
    }
    __sync_synchronize();
    uint32_t page_value = *page.page;
    if (page_value == 0) {
        printf("FAIL: idle_fence page was not triggered by the server\n");
        result = 1;
    }
    printf("FENCE idle-fence %s pixmap=0x%x fence=0x%x page=%u msc=%llu mode=%u\n",
           result == 0 ? "ok" : "FAIL", idle.pixmap, idle.idle_fence, page_value,
           (unsigned long long)complete.msc, (unsigned)complete.mode);
    XFreeGC(c->dpy, gc);
    XFreePixmap(c->dpy, pixmap);
    XDestroyWindow(c->dpy, window);
    XFlush(c->dpy);
    destroy_fence_page(&page);
    return result;
}

int main(int argc, char **argv)
{
    (void)argc;
    (void)argv;
    client c;
    if (open_client(&c) != 0) return 1;
    if (c.present < 0) {
        fprintf(stderr, "fence-probe: the server does not advertise Present\n");
        return 1;
    }
    if (c.dri3 < 0) {
        fprintf(stderr, "fence-probe: the server does not advertise DRI3\n");
        return 1;
    }
    XSync(c.dpy, False);
    uint32_t eid_wait = probe_alloc_id(c.dpy);
    uint32_t fence_wait = probe_alloc_id(c.dpy);
    uint32_t eid_idle = probe_alloc_id(c.dpy);
    uint32_t fence_idle = probe_alloc_id(c.dpy);
    if (query_present_version(&c) != 0 || query_dri3_version(&c) != 0) {
        fprintf(stderr, "fence-probe: QueryVersion failed\n");
        return 1;
    }

    int failures = 0;
    int wait_result = test_wait_fence(&c, eid_wait, fence_wait);
    if (wait_result != 0) failures += (wait_result > 0 ? wait_result : 1);
    int idle_result = test_idle_fence(&c, eid_idle, fence_idle);
    if (idle_result != 0) failures += (idle_result > 0 ? idle_result : 1);

    XFlush(c.dpy);
    close(c.fd);
    printf("FENCE RESULT %s failures=%d\n", failures == 0 ? "PASS" : "FAIL", failures);
    return failures == 0 ? 0 : 1;
}
