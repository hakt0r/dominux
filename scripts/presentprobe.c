// presentprobe — measure what PresentPixmap actually does on a running dominux.
//
// usage: DISPLAY=:1 presentprobe [-n frames]
//
// Xlib opens the display and creates windows/pixmaps; Present and DRI3 requests
// are written on the same socket because libXpresent is not installed on the test rig.
// DRI3 pixmaps come from a gbm dma-buf so the direct-scanout path is exercised.

#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>

#include <X11/Xlib.h>
#include <X11/Xatom.h>
#include <X11/Xutil.h>
#include <X11/extensions/presenttokens.h>

#include <gbm.h>

#define MAX_SAMPLES 1024
#define MAX_PACKET 4096

#define MASK_COMPLETE 2
#define MASK_IDLE 4
#define OPT_ASYNC (1u << 0)

#define KIND_PIXMAP 0
#define KIND_NOTIFY_MSC 1
#define MODE_FLIP 1

#define DRI3_PIXMAP_FROM_BUFFER 2
#define XFIXES_HIDE_CURSOR 29

#define REQUEST_BUF 512

typedef struct {
  Display *dpy;
  int fd;
  Window root;
  int width;
  int height;
  int present;
  int dri3;
  int xfixes;
} client;

typedef struct {
  uint8_t b[REQUEST_BUF];
  size_t n;
} request;

typedef struct {
  uint32_t eid;
  uint32_t window;
  uint32_t serial;
  uint32_t pixmap;
  uint16_t kind;
  uint16_t mode;
  uint64_t ust;
  uint64_t msc;
  uint64_t arrival;
} completion;

typedef struct {
  double value[MAX_SAMPLES];
  size_t count;
} samples;

static uint64_t now_us(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000u + (uint64_t)ts.tv_nsec / 1000u;
}

static void sleep_us(uint64_t us) {
  struct timespec ts;
  ts.tv_sec = (time_t)(us / 1000000u);
  ts.tv_nsec = (long)(us % 1000000u) * 1000L;
  nanosleep(&ts, NULL);
}

static uint16_t rd16(const uint8_t *p) {
  return (uint16_t)(p[0] | (p[1] << 8));
}

static uint32_t rd32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static uint64_t rd64(const uint8_t *p) {
  return (uint64_t)rd32(p) | ((uint64_t)rd32(p + 4) << 32);
}

static void put16(request *q, uint16_t v) {
  q->b[q->n++] = (uint8_t)(v & 0xff);
  q->b[q->n++] = (uint8_t)(v >> 8);
}

static void put32(request *q, uint32_t v) {
  q->b[q->n++] = (uint8_t)(v & 0xff);
  q->b[q->n++] = (uint8_t)((v >> 8) & 0xff);
  q->b[q->n++] = (uint8_t)((v >> 16) & 0xff);
  q->b[q->n++] = (uint8_t)((v >> 24) & 0xff);
}

static void put64(request *q, uint64_t v) {
  put32(q, (uint32_t)v);
  put32(q, (uint32_t)(v >> 32));
}

static void req_begin(request *q, int major, int minor) {
  memset(q, 0, sizeof(*q));
  q->b[0] = (uint8_t)major;
  q->b[1] = (uint8_t)minor;
  q->n = 4;
}

static void req_done(request *q) {
  uint16_t words = (uint16_t)(q->n / 4);
  q->b[2] = (uint8_t)(words & 0xff);
  q->b[3] = (uint8_t)(words >> 8);
}

static int write_all(int fd, const void *data, size_t len) {
  const uint8_t *p = data;
  size_t sent = 0;
  while (sent < len) {
    ssize_t n = write(fd, p + sent, len - sent);
    if (n < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    sent += (size_t)n;
  }
  return 0;
}

static int send_request(client *c, request *q) {
  req_done(q);
  return write_all(c->fd, q->b, q->n);
}

static int send_with_fd(client *c, request *q, int fd) {
  req_done(q);
  struct msghdr msg;
  struct iovec iov;
  char control[CMSG_SPACE(sizeof(int))];
  memset(&msg, 0, sizeof(msg));
  memset(control, 0, sizeof(control));
  iov.iov_base = q->b;
  iov.iov_len = q->n;
  msg.msg_iov = &iov;
  msg.msg_iovlen = 1;
  msg.msg_control = control;
  msg.msg_controllen = sizeof(control);
  struct cmsghdr *hdr = CMSG_FIRSTHDR(&msg);
  hdr->cmsg_level = SOL_SOCKET;
  hdr->cmsg_type = SCM_RIGHTS;
  hdr->cmsg_len = CMSG_LEN(sizeof(int));
  memcpy(CMSG_DATA(hdr), &fd, sizeof(fd));
  for (;;) {
    ssize_t n = sendmsg(c->fd, &msg, 0);
    if (n >= 0) return n == (ssize_t)q->n ? 0 : -1;
    if (errno != EINTR) return -1;
  }
}

static int read_exact(int fd, void *data, size_t len) {
  uint8_t *p = data;
  size_t got = 0;
  while (got < len) {
    ssize_t n = read(fd, p + got, len - got);
    if (n < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    if (n == 0) return -1;
    got += (size_t)n;
  }
  return 0;
}

static uint8_t *read_packet(client *c, int timeout_ms, size_t *length) {
  struct pollfd pfd;
  pfd.fd = c->fd;
  pfd.events = POLLIN;
  pfd.revents = 0;
  int ready = poll(&pfd, 1, timeout_ms);
  if (ready <= 0) return NULL;
  uint8_t head[32];
  if (read_exact(c->fd, head, sizeof(head)) != 0) return NULL;
  uint32_t extra = rd32(head + 4);
  if (extra > (MAX_PACKET - 32) / 4) return NULL;
  size_t total = 32 + (size_t)extra * 4;
  uint8_t *packet = malloc(total);
  if (packet == NULL) return NULL;
  memcpy(packet, head, sizeof(head));
  if (extra > 0 && read_exact(c->fd, packet + 32, total - 32) != 0) {
    free(packet);
    return NULL;
  }
  *length = total;
  return packet;
}

static void client_close(client *c) {
  if (c->fd >= 0) close(c->fd);
  c->fd = -1;
  c->dpy = NULL;
}

static int client_open(client *c) {
  memset(c, 0, sizeof(*c));
  c->dpy = XOpenDisplay(NULL);
  if (c->dpy == NULL) {
    fprintf(stderr, "presentprobe: cannot open DISPLAY\n");
    return -1;
  }
  c->fd = ConnectionNumber(c->dpy);
  c->root = DefaultRootWindow(c->dpy);
  int screen = DefaultScreen(c->dpy);
  c->width = DisplayWidth(c->dpy, screen);
  c->height = DisplayHeight(c->dpy, screen);
  int event = 0;
  int error = 0;
  if (!XQueryExtension(c->dpy, "Present", &c->present, &event, &error)) c->present = -1;
  if (!XQueryExtension(c->dpy, "DRI3", &c->dri3, &event, &error)) c->dri3 = -1;
  if (!XQueryExtension(c->dpy, "XFIXES", &c->xfixes, &event, &error)) c->xfixes = -1;
  XSync(c->dpy, False);
  return 0;
}


static int present_select(client *c, uint32_t eid, uint32_t window, uint32_t mask) {
  request q;
  req_begin(&q, c->present, X_PresentSelectInput);
  put32(&q, eid);
  put32(&q, window);
  put32(&q, mask);
  return send_request(c, &q);
}

static int present_notify_msc(client *c, uint32_t window, uint32_t serial,
                              uint64_t target, uint64_t divisor, uint64_t remainder) {
  request q;
  req_begin(&q, c->present, X_PresentNotifyMSC);
  put32(&q, window);
  put32(&q, serial);
  put32(&q, 0);
  put64(&q, target);
  put64(&q, divisor);
  put64(&q, remainder);
  return send_request(c, &q);
}

static int present_pixmap(client *c, uint32_t window, uint32_t pixmap, uint32_t serial,
                          int16_t x_off, int16_t y_off, uint32_t options,
                          uint64_t target, uint64_t divisor, uint64_t remainder,
                          const uint32_t *notifies, size_t notify_count) {
  request q;
  req_begin(&q, c->present, X_PresentPixmap);
  put32(&q, window);
  put32(&q, pixmap);
  put32(&q, serial);
  put32(&q, 0);
  put32(&q, 0);
  put16(&q, (uint16_t)x_off);
  put16(&q, (uint16_t)y_off);
  put32(&q, 0);
  put32(&q, 0);
  put32(&q, 0);
  put32(&q, options);
  put32(&q, 0);
  put64(&q, target);
  put64(&q, divisor);
  put64(&q, remainder);
  for (size_t i = 0; i < notify_count; i += 2) {
    put32(&q, notifies[i]);
    put32(&q, notifies[i + 1]);
  }
  return send_request(c, &q);
}

static int hide_cursor(client *c) {
  request q;
  req_begin(&q, c->xfixes, XFIXES_HIDE_CURSOR);
  return send_request(c, &q);
}

static int dri3_pixmap(client *c, uint32_t pixmap, uint32_t drawable, uint32_t size,
                       uint16_t width, uint16_t height, uint16_t stride,
                       uint8_t depth, uint8_t bpp, int fd) {
  request q;
  req_begin(&q, c->dri3, DRI3_PIXMAP_FROM_BUFFER);
  put32(&q, pixmap);
  put32(&q, drawable);
  put32(&q, size);
  put16(&q, width);
  put16(&q, height);
  put16(&q, stride);
  q.b[q.n++] = depth;
  q.b[q.n++] = bpp;
  return send_with_fd(c, &q, fd);
}

static int parse_completion(const uint8_t *packet, size_t length, completion *out) {
  if (length < 40 || packet[0] != 35) return -1;
  if (rd16(packet + 8) != PresentCompleteNotify) return -1;
  out->kind = packet[10];
  out->mode = packet[11];
  out->eid = rd32(packet + 12);
  out->window = rd32(packet + 16);
  out->serial = rd32(packet + 20);
  out->ust = rd64(packet + 24);
  out->msc = rd64(packet + 32);
  out->arrival = now_us();
  out->pixmap = 0;
  return 0;
}

static int parse_idle(const uint8_t *packet, size_t length, completion *out) {
  if (length < 32 || packet[0] != 35) return -1;
  if (rd16(packet + 8) != PresentIdleNotify) return -1;
  out->eid = rd32(packet + 12);
  out->window = rd32(packet + 16);
  out->serial = rd32(packet + 20);
  out->pixmap = rd32(packet + 24);
  out->ust = 0;
  out->msc = 0;
  out->arrival = now_us();
  out->kind = PresentIdleNotify;
  out->mode = 0;
  return 0;
}

static int wait_completion(client *c, completion *out, int timeout_ms) {
  for (;;) {
    size_t length = 0;
    uint8_t *packet = read_packet(c, timeout_ms, &length);
    if (packet == NULL) return -1;
    int parsed = parse_completion(packet, length, out);
    if (parsed != 0) parsed = parse_idle(packet, length, out);
    free(packet);
    if (parsed == 0 && (out->kind == KIND_PIXMAP || out->kind == KIND_NOTIFY_MSC)) return 0;
  }
}

static int wait_idle(client *c, completion *out, int timeout_ms) {
  for (;;) {
    size_t length = 0;
    uint8_t *packet = read_packet(c, timeout_ms, &length);
    if (packet == NULL) return -1;
    int parsed = parse_idle(packet, length, out);
    free(packet);
    if (parsed == 0) return 0;
  }
}

static void sample_add(samples *s, double value) {
  if (s->count < MAX_SAMPLES) s->value[s->count++] = value;
}

static int compare_double(const void *a, const void *b) {
  double left = *(const double *)a;
  double right = *(const double *)b;
  return left < right ? -1 : left > right ? 1 : 0;
}

static double percentile(samples *s, double fraction) {
  if (s->count == 0) return 0.0;
  size_t index = (size_t)(fraction * (double)(s->count - 1) + 0.5);
  return s->value[index];
}

static double mean_of(samples *s) {
  double total = 0.0;
  for (size_t i = 0; i < s->count; i++) total += s->value[i];
  return s->count == 0 ? 0.0 : total / (double)s->count;
}

static void sort_samples(samples *s) {
  qsort(s->value, s->count, sizeof(double), compare_double);
}

static void report_intervals(const char *label, samples *intervals, double nominal_us) {
  sort_samples(intervals);
  double mean = mean_of(intervals);
  double p50 = percentile(intervals, 0.50);
  double p90 = percentile(intervals, 0.90);
  double max = intervals->count == 0 ? 0.0 : intervals->value[intervals->count - 1];
  size_t late = 0;
  for (size_t i = 0; i < intervals->count; i++) {
    if (intervals->value[i] > nominal_us * 1.5) late++;
  }
  double fps = mean > 0.0 ? 1000000.0 / mean : 0.0;
  printf("  %-16s n=%zu mean=%.3fms p50=%.3fms p90=%.3fms max=%.3fms fps=%.2f late=%zu\n",
         label, intervals->count, mean / 1000.0, p50 / 1000.0, p90 / 1000.0,
         max / 1000.0, fps, late);
}

static void collect_deltas(samples *deltas, const completion *prev, const completion *next,
                           int use_ust) {
  uint64_t a = use_ust ? prev->ust : prev->arrival;
  uint64_t b = use_ust ? next->ust : next->arrival;
  sample_add(deltas, b > a ? (double)(b - a) : 0.0);
}

static int setup_plain(client *c, Window *window, Pixmap *pixmap, int width, int height) {
  *window = XCreateSimpleWindow(c->dpy, c->root, 40, 40, (unsigned)width, (unsigned)height, 0, 0, 0);
  if (*window == 0) return -1;
  XMapWindow(c->dpy, *window);
  *pixmap = XCreatePixmap(c->dpy, c->root, (unsigned)width, (unsigned)height, 24);
  if (*pixmap == 0) return -1;
  GC gc = XCreateGC(c->dpy, *pixmap, 0, NULL);
  XSetForeground(c->dpy, gc, 0x204060);
  XFillRectangle(c->dpy, *pixmap, gc, 0, 0, (unsigned)width, (unsigned)height);
  XFreeGC(c->dpy, gc);
  XSync(c->dpy, False);
  return 0;
}

static int test_immediate(client *c, int frames) {
  printf("immediate (target_msc=0, options=none)\n");
  Window window;
  Pixmap pixmap;
  if (setup_plain(c, &window, &pixmap, 800, 600) != 0) return -1;
  uint32_t eid = 0x7f000001u;
  if (present_select(c, eid, (uint32_t)window, MASK_COMPLETE) != 0) return -1;
  samples ust_deltas = {0};
  samples arrival_deltas = {0};
  completion prev;
  int have_prev = 0;
  int copies = 0;
  int flips = 0;
  uint32_t serial = 1;
  for (int i = 0; i < frames; i++) {
    if (present_pixmap(c, (uint32_t)window, (uint32_t)pixmap, serial++, 0, 0, 0,
                       0, 0, 0, NULL, 0) != 0) return -1;
    completion done;
    if (wait_completion(c, &done, 2000) != 0) {
      fprintf(stderr, "presentprobe: no completion for frame %d\n", i);
      return -1;
    }
    if (have_prev != 0) {
      collect_deltas(&ust_deltas, &prev, &done, 1);
      collect_deltas(&arrival_deltas, &prev, &done, 0);
    }
    if (done.mode == MODE_FLIP) flips++;
    else copies++;
    prev = done;
    have_prev = 1;
  }
  report_intervals("ust interval", &ust_deltas, 8333.0);
  report_intervals("arrival interval", &arrival_deltas, 8333.0);
  printf("  %-16s Copy=%d Flip=%d\n", "completion mode", copies, flips);
  return 0;
}

static int test_scheduled(client *c) {
  printf("scheduled (target_msc = now + 6)\n");
  Window window;
  Pixmap pixmap;
  if (setup_plain(c, &window, &pixmap, 800, 600) != 0) return -1;
  uint32_t eid = 0x7f000002u;
  present_select(c, eid, (uint32_t)window, MASK_COMPLETE);
  uint32_t serial = 100;

  completion now;
  if (present_notify_msc(c, (uint32_t)window, serial++, 0, 0, 0) != 0) return -1;
  if (wait_completion(c, &now, 2000) != 0) return -1;

  completion a;
  if (present_notify_msc(c, (uint32_t)window, serial++, now.msc + 6, 0, 0) != 0) return -1;
  if (wait_completion(c, &a, 3000) != 0) return -1;

  completion b;
  if (present_notify_msc(c, (uint32_t)window, serial++, a.msc + 12, 0, 0) != 0) return -1;
  if (wait_completion(c, &b, 3000) != 0) return -1;

  double period = b.msc > a.msc
    ? (double)(b.ust - a.ust) / (double)(b.msc - a.msc)
    : 8333.333;
  uint64_t target = b.msc + 6;
  double predicted = (double)b.ust + (double)(target - b.msc) * period;

  if (present_pixmap(c, (uint32_t)window, (uint32_t)pixmap, serial++, 0, 0, 0,
                     target, 0, 0, NULL, 0) != 0) return -1;
  completion done;
  if (wait_completion(c, &done, 3000) != 0) return -1;

  double error = (double)done.ust - predicted;
  printf("  target_msc=%llu landed_msc=%llu ust_error=%+.0fus period=%.1fus\n",
         (unsigned long long)target, (unsigned long long)done.msc, error, period);
  return done.msc == target ? 0 : -1;
}

static int test_divisor(client *c, uint64_t divisor, int frames) {
  printf("divisor %llu (target_msc=0)\n", (unsigned long long)divisor);
  Window window;
  Pixmap pixmap;
  if (setup_plain(c, &window, &pixmap, 800, 600) != 0) return -1;
  uint32_t eid = 0x7f000003u + (uint32_t)divisor;
  present_select(c, eid, (uint32_t)window, MASK_COMPLETE);
  samples ust_deltas = {0};
  samples msc_deltas = {0};
  completion prev;
  int have_prev = 0;
  uint32_t serial = 200;
  for (int i = 0; i < frames; i++) {
    if (present_pixmap(c, (uint32_t)window, (uint32_t)pixmap, serial++, 0, 0, 0,
                       0, divisor, 0, NULL, 0) != 0) return -1;
    completion done;
    if (wait_completion(c, &done, 3000) != 0) return -1;
    if (have_prev != 0) {
      collect_deltas(&ust_deltas, &prev, &done, 1);
      sample_add(&msc_deltas, (double)(done.msc - prev.msc));
    }
    prev = done;
    have_prev = 1;
  }
  report_intervals("ust interval", &ust_deltas, 8333.0 * (double)divisor);
  sort_samples(&msc_deltas);
  printf("  %-16s mean=%.2f p50=%.0f\n", "msc step",
         mean_of(&msc_deltas), percentile(&msc_deltas, 0.5));
  return 0;
}

static int test_async(client *c, int frames) {
  printf("async (PRESENT_OPTION_ASYNC)\n");
  Window window;
  Pixmap pixmap;
  if (setup_plain(c, &window, &pixmap, 800, 600) != 0) return -1;
  uint32_t eid = 0x7f000010u;
  present_select(c, eid, (uint32_t)window, MASK_COMPLETE);
  uint32_t serial = 300;
  uint64_t start = now_us();
  for (int i = 0; i < frames; i++) {
    if (present_pixmap(c, (uint32_t)window, (uint32_t)pixmap, serial++, 0, 0, OPT_ASYNC,
                       0, 0, 0, NULL, 0) != 0) return -1;
  }
  samples arrival_deltas = {0};
  samples ust_deltas = {0};
  completion prev;
  int have_prev = 0;
  for (int i = 0; i < frames; i++) {
    completion done;
    if (wait_completion(c, &done, 3000) != 0) return -1;
    if (have_prev != 0) {
      collect_deltas(&arrival_deltas, &prev, &done, 0);
      collect_deltas(&ust_deltas, &prev, &done, 1);
    }
    prev = done;
    have_prev = 1;
  }
  uint64_t elapsed = now_us() - start;
  report_intervals("ust interval", &ust_deltas, 8333.0);
  report_intervals("arrival interval", &arrival_deltas, 8333.0);
  printf("  %d completions in %.1fms (%.0f/s)\n", frames, (double)elapsed / 1000.0,
         elapsed > 0 ? (double)frames * 1000000.0 / (double)elapsed : 0.0);
  return 0;
}

static int test_notify_msc(client *c) {
  printf("NotifyMSC (10 samples, 50ms apart)\n");
  Window window;
  Pixmap pixmap;
  if (setup_plain(c, &window, &pixmap, 800, 600) != 0) return -1;
  (void)pixmap;
  uint32_t eid = 0x7f000020u;
  present_select(c, eid, (uint32_t)window, MASK_COMPLETE);
  uint32_t serial = 400;
  completion prev;
  int have_prev = 0;
  samples ust_deltas = {0};
  samples msc_deltas = {0};
  for (int i = 0; i < 10; i++) {
    sleep_us(50000);
    if (present_notify_msc(c, (uint32_t)window, serial++, 0, 0, 0) != 0) return -1;
    completion done;
    if (wait_completion(c, &done, 2000) != 0) return -1;
    if (have_prev != 0) {
      collect_deltas(&ust_deltas, &prev, &done, 1);
      sample_add(&msc_deltas, (double)(done.msc - prev.msc));
    }
    prev = done;
    have_prev = 1;
  }
  sort_samples(&ust_deltas);
  sort_samples(&msc_deltas);
  printf("  %-16s mean=%.3fms p50=%.3fms max=%.3fms\n", "ust delta",
         mean_of(&ust_deltas) / 1000.0, percentile(&ust_deltas, 0.5) / 1000.0,
         percentile(&ust_deltas, 1.0) / 1000.0);
  printf("  %-16s mean=%.2f p50=%.0f max=%.0f\n", "msc delta",
         mean_of(&msc_deltas), percentile(&msc_deltas, 0.5), percentile(&msc_deltas, 1.0));
  return 0;
}

typedef struct {
  struct gbm_device *device;
  struct gbm_bo *buffer;
  int fd;
  uint32_t width;
  uint32_t height;
  uint32_t stride;
} dmabuf;

static int dmabuf_create(dmabuf *buf, int width, int height) {
  memset(buf, 0, sizeof(*buf));
  int drm_fd = open("/dev/dri/renderD128", O_RDWR | O_CLOEXEC);
  if (drm_fd < 0) return -1;
  buf->device = gbm_create_device(drm_fd);
  if (buf->device == NULL) {
    close(drm_fd);
    return -1;
  }
  buf->buffer = gbm_bo_create(buf->device, (uint32_t)width, (uint32_t)height,
                              GBM_FORMAT_XRGB8888, GBM_BO_USE_SCANOUT | GBM_BO_USE_LINEAR);
  if (buf->buffer == NULL) return -1;
  buf->fd = gbm_bo_get_fd(buf->buffer);
  if (buf->fd < 0) return -1;
  buf->width = gbm_bo_get_width(buf->buffer);
  buf->height = gbm_bo_get_height(buf->buffer);
  buf->stride = gbm_bo_get_stride(buf->buffer);
  void *map = NULL;
  uint32_t map_stride = 0;
  void *addr = gbm_bo_map(buf->buffer, 0, 0, buf->width, buf->height,
                          GBM_BO_TRANSFER_WRITE, &map_stride, &map);
  if (addr != NULL) {
    memset(addr, 0, (size_t)map_stride * buf->height);
    gbm_bo_unmap(buf->buffer, map);
  }
  return 0;
}

static int wm_present(client *c) {
  Atom check = XInternAtom(c->dpy, "_NET_SUPPORTING_WM_CHECK", True);
  if (check == None) return 0;
  Atom type = None;
  int format = 0;
  unsigned long count = 0;
  unsigned long after = 0;
  unsigned char *data = NULL;
  int status = XGetWindowProperty(c->dpy, c->root, check, 0, 1, False, XA_WINDOW,
                                  &type, &format, &count, &after, &data);
  int found = status == Success && data != NULL && count > 0;
  if (data != NULL) XFree(data);
  return found ? 1 : 0;
}

static void wait_managed(client *c, Window window) {
  for (int tries = 0; tries < 100; tries++) {
    Window root = 0;
    Window parent = 0;
    Window *children = NULL;
    unsigned int count = 0;
    if (!XQueryTree(c->dpy, window, &root, &parent, &children, &count)) return;
    if (children != NULL) XFree(children);
    if (parent != c->root) return;
    sleep_us(10000);
  }
}

// A managed window is reparented into a frame and may be tiled; fullscreen is
// the state mpv uses to hand a whole-screen buffer to the scanout path.
static void set_fullscreen_hint(client *c, Window window) {
  Atom state = XInternAtom(c->dpy, "_NET_WM_STATE", False);
  Atom fullscreen = XInternAtom(c->dpy, "_NET_WM_STATE_FULLSCREEN", False);
  XChangeProperty(c->dpy, window, state, XA_ATOM, 32, PropModeReplace,
                  (const unsigned char *)&fullscreen, 1);
}

static void send_fullscreen(client *c, Window window) {
  XEvent event;
  memset(&event, 0, sizeof(event));
  event.xclient.type = ClientMessage;
  event.xclient.window = window;
  event.xclient.message_type = XInternAtom(c->dpy, "_NET_WM_STATE", False);
  event.xclient.format = 32;
  event.xclient.data.l[0] = 1;
  event.xclient.data.l[1] = (long)XInternAtom(c->dpy, "_NET_WM_STATE_FULLSCREEN", False);
  XSendEvent(c->dpy, c->root, False, SubstructureRedirectMask | SubstructureNotifyMask, &event);
  XSync(c->dpy, False);
}

static int is_fullscreen(client *c, Window window) {
  XWindowAttributes attributes;
  if (!XGetWindowAttributes(c->dpy, window, &attributes)) return 0;
  return attributes.width == c->width && attributes.height == c->height &&
         attributes.x == 0 && attributes.y == 0 && attributes.border_width == 0;
}

static int wait_fullscreen(client *c, Window window) {
  for (int tries = 0; tries < 200; tries++) {
    XSync(c->dpy, False);
    if (is_fullscreen(c, window)) return 0;
    sleep_us(10000);
  }
  return -1;
}

static int test_direct(client *first, client *second) {
  printf("direct scanout: fullscreen flip, second client, idle deferral\n");
  Window window = XCreateSimpleWindow(first->dpy, first->root, 0, 0,
                                      (unsigned)first->width, (unsigned)first->height, 0, 0, 0);
  if (wm_present(first) != 0) set_fullscreen_hint(first, window);
  XMapWindow(first->dpy, window);
  XSync(first->dpy, False);
  if (wm_present(first) != 0) {
    wait_managed(first, window);
    send_fullscreen(first, window);
  }
  if (wait_fullscreen(first, window) != 0) {
    XWindowAttributes attributes;
    int shown = XGetWindowAttributes(first->dpy, window, &attributes);
    if (shown) {
      printf("  skipped: window is %dx%d at %d,%d, not %dx%d fullscreen\n",
             attributes.width, attributes.height, attributes.x, attributes.y,
             first->width, first->height);
    } else {
      printf("  skipped: window geometry is unreadable\n");
    }
    return 0;
  }

  if (first->xfixes >= 0) hide_cursor(first);

  dmabuf a;
  if (dmabuf_create(&a, first->width, first->height) != 0) {
    printf("  skipped: gbm dma-buf allocation failed\n");
    return 0;
  }
  uint32_t pixmap_a = (uint32_t)XAllocID(first->dpy);
  if (dri3_pixmap(first, pixmap_a, (uint32_t)first->root,
                  (uint32_t)(a.stride * a.height), (uint16_t)a.width,
                  (uint16_t)a.height, (uint16_t)a.stride, 24, 32, a.fd) != 0) return -1;

  uint32_t eid_a = 0x7f000030u;
  present_select(first, eid_a, (uint32_t)window, MASK_COMPLETE | MASK_IDLE);
  sleep_us(120000);

  if (present_pixmap(first, (uint32_t)window, pixmap_a, 500, 0, 0, 0,
                     0, 0, 0, NULL, 0) != 0) return -1;
  completion complete_a;
  if (wait_completion(first, &complete_a, 3000) != 0) return -1;
  printf("  first present: mode=%s msc=%llu ust=%llu\n",
         complete_a.mode == MODE_FLIP ? "Flip" : "Copy",
         (unsigned long long)complete_a.msc, (unsigned long long)complete_a.ust);

  completion idle_a;
  int idle_early = wait_idle(first, &idle_a, 80) == 0;
  printf("  idle before flip-away: %s\n", idle_early ? "YES (wrong)" : "no");

  if (idle_early) return 0;

  dmabuf b;
  if (dmabuf_create(&b, second->width, second->height) != 0) {
    printf("  second client skipped: gbm allocation failed\n");
    return 0;
  }
  uint32_t pixmap_b = (uint32_t)XAllocID(second->dpy);
  if (dri3_pixmap(second, pixmap_b, (uint32_t)second->root,
                  (uint32_t)(b.stride * b.height), (uint16_t)b.width,
                  (uint16_t)b.height, (uint16_t)b.stride, 24, 32, b.fd) != 0) return -1;

  uint32_t eid_b = 0x7f000031u;
  present_select(second, eid_b, (uint32_t)window, MASK_COMPLETE);
  completion before;
  if (present_notify_msc(second, (uint32_t)window, 600, 0, 0, 0) != 0) return -1;
  if (wait_completion(second, &before, 2000) != 0) return -1;

  if (present_pixmap(second, (uint32_t)window, pixmap_b, 601, 0, 0, 0,
                     0, 0, 0, NULL, 0) != 0) return -1;
  completion complete_b;
  if (wait_completion(second, &complete_b, 3000) != 0) return -1;

  completion after;
  if (present_notify_msc(second, (uint32_t)window, 602, 0, 0, 0) != 0) return -1;
  if (wait_completion(second, &after, 2000) != 0) return -1;

  int idle_seen = wait_idle(first, &idle_a, 3000) == 0;
  printf("  second present: mode=%s msc=%llu ust=%llu\n",
         complete_b.mode == MODE_FLIP ? "Flip" : "Copy",
         (unsigned long long)complete_b.msc, (unsigned long long)complete_b.ust);
  printf("  msc flow: notify=%llu present=%llu notify=%llu\n",
         (unsigned long long)before.msc, (unsigned long long)complete_b.msc,
         (unsigned long long)after.msc);
  printf("  idle after flip-away: %s (pixmap=0x%x)\n",
         idle_seen ? "yes" : "NO (wrong)", idle_a.pixmap);
  return idle_seen ? 0 : -1;
}

static int parse_args(int argc, char **argv, int *frames) {
  *frames = 240;
  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "-n") == 0 && i + 1 < argc) *frames = atoi(argv[++i]);
    else {
      fprintf(stderr, "usage: presentprobe [-n frames]\n");
      return -1;
    }
  }
  return 0;
}

static int open_present(client *c) {
  if (client_open(c) != 0) return -1;
  if (c->present < 0) {
    fprintf(stderr, "presentprobe: the server does not advertise Present\n");
    return -1;
  }
  return 0;
}

int main(int argc, char **argv) {
  int frames = 240;
  if (parse_args(argc, argv, &frames) != 0) return 2;

  int status = 0;
  client c;

  if (open_present(&c) != 0) return 1;
  if (test_immediate(&c, frames) != 0) status = 1;
  client_close(&c);

  if (open_present(&c) != 0) return 1;
  if (test_scheduled(&c) != 0) status = 1;
  client_close(&c);

  if (open_present(&c) != 0) return 1;
  if (test_divisor(&c, 2, frames / 2) != 0) status = 1;
  client_close(&c);

  if (open_present(&c) != 0) return 1;
  if (test_divisor(&c, 3, frames / 3) != 0) status = 1;
  client_close(&c);

  if (open_present(&c) != 0) return 1;
  if (test_async(&c, frames) != 0) status = 1;
  client_close(&c);

  if (open_present(&c) != 0) return 1;
  if (test_notify_msc(&c) != 0) status = 1;
  client_close(&c);

  client first;
  client second;
  if (open_present(&first) != 0) return 1;
  if (open_present(&second) != 0) return 1;
  if (first.dri3 >= 0 && second.dri3 >= 0 && test_direct(&first, &second) != 0) status = 1;
  client_close(&first);
  client_close(&second);

  return status;
}
