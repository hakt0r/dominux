/* wlframe-client — measure wl_surface.frame pacing and wp_presentation feedback.
 *
 * It maps one xdg_toplevel, keeps committing a 256x256 shm buffer, requests one
 * frame callback and one presentation feedback per commit, and prints the
 * interval distribution plus the callback-vs-presented timing error.
 */

#define _GNU_SOURCE

#include <errno.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

#include <wayland-client.h>

#include "xdg-shell-client-protocol.h"
#include "presentation-time-client-protocol.h"

#define WIDTH 256
#define HEIGHT 256
#define DEFAULT_FRAMES 240
#define DISPATCH_TIMEOUT_MS 5000
#define TOTAL_TIMEOUT_MS 20000

struct client;

struct sample {
    struct client *client;
    uint32_t cb_ms;
    uint64_t present_ns;
    uint32_t refresh;
    uint32_t flags;
    uint64_t seq;
    int has_cb;
    int has_present;
};

struct client {
    struct wl_display *display;
    struct wl_registry *registry;
    struct wl_compositor *compositor;
    struct wl_shm *shm;
    struct xdg_wm_base *wm_base;
    struct wp_presentation *presentation;
    struct wl_surface *surface;
    struct xdg_surface *xdg_surface;
    struct xdg_toplevel *toplevel;
    struct wl_buffer *buffer;
    struct sample *samples;
    int max_frames;
    int issued;
    int callbacks;
    int presented;
    int configured;
    int done;
    int failed;
    uint32_t clock_id;
    uint32_t refresh;
    uint32_t flags;
};

static void render_frame(struct client *state);

static uint64_t now_ms(void)
{
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (uint64_t)now.tv_sec * 1000ull + (uint64_t)now.tv_nsec / 1000000ull;
}

static void frame_done(void *data, struct wl_callback *callback, uint32_t time)
{
    struct sample *sample = data;
    struct client *state = sample->client;

    wl_callback_destroy(callback);
    sample->cb_ms = time;
    sample->has_cb = 1;
    state->callbacks++;
    if (state->issued < state->max_frames)
        render_frame(state);
    else
        state->done = 1;
}

static const struct wl_callback_listener callback_listener = {
    .done = frame_done,
};

static void ack_configure(void *data, struct xdg_surface *surface, uint32_t serial)
{
    struct client *state = data;
    xdg_surface_ack_configure(surface, serial);
    state->configured = 1;
}

static const struct xdg_surface_listener surface_listener = {
    .configure = ack_configure,
};

static void toplevel_configure(void *data, struct xdg_toplevel *toplevel,
                               int32_t width, int32_t height, struct wl_array *states)
{
    (void)data;
    (void)toplevel;
    (void)width;
    (void)height;
    (void)states;
}

static void toplevel_close(void *data, struct xdg_toplevel *toplevel)
{
    struct client *state = data;
    (void)toplevel;
    state->done = 1;
}

static void toplevel_bounds(void *data, struct xdg_toplevel *toplevel,
                            int32_t width, int32_t height)
{
    (void)data;
    (void)toplevel;
    (void)width;
    (void)height;
}

static const struct xdg_toplevel_listener toplevel_listener = {
    .configure = toplevel_configure,
    .close = toplevel_close,
    .configure_bounds = toplevel_bounds,
};

static void wm_ping(void *data, struct xdg_wm_base *wm_base, uint32_t serial)
{
    (void)data;
    xdg_wm_base_pong(wm_base, serial);
}

static const struct xdg_wm_base_listener wm_listener = {
    .ping = wm_ping,
};

static void presentation_clock_id(void *data, struct wp_presentation *presentation, uint32_t clk_id)
{
    struct client *state = data;
    (void)presentation;
    state->clock_id = clk_id;
}

static const struct wp_presentation_listener presentation_listener = {
    .clock_id = presentation_clock_id,
};

static void feedback_sync_output(void *data, struct wp_presentation_feedback *feedback,
                                 struct wl_output *output)
{
    (void)data;
    (void)feedback;
    (void)output;
}

static void feedback_presented(void *data, struct wp_presentation_feedback *feedback,
                               uint32_t tv_sec_hi, uint32_t tv_sec_lo, uint32_t tv_nsec,
                               uint32_t refresh, uint32_t seq_hi, uint32_t seq_lo, uint32_t flags)
{
    struct sample *sample = data;
    sample->present_ns = (((uint64_t)tv_sec_hi << 32) | tv_sec_lo) * 1000000000ull + tv_nsec;
    sample->refresh = refresh;
    sample->flags = flags;
    sample->seq = ((uint64_t)seq_hi << 32) | seq_lo;
    sample->has_present = 1;
    sample->client->presented++;
    wp_presentation_feedback_destroy(feedback);
}

static void feedback_discarded(void *data, struct wp_presentation_feedback *feedback)
{
    (void)data;
    wp_presentation_feedback_destroy(feedback);
}

static const struct wp_presentation_feedback_listener feedback_listener = {
    .sync_output = feedback_sync_output,
    .presented = feedback_presented,
    .discarded = feedback_discarded,
};

static void registry_global(void *data, struct wl_registry *registry, uint32_t name,
                            const char *interface, uint32_t version)
{
    struct client *state = data;

    if (strcmp(interface, wl_compositor_interface.name) == 0)
        state->compositor = wl_registry_bind(registry, name, &wl_compositor_interface, version < 4 ? version : 4);
    else if (strcmp(interface, wl_shm_interface.name) == 0)
        state->shm = wl_registry_bind(registry, name, &wl_shm_interface, 1);
    else if (strcmp(interface, xdg_wm_base_interface.name) == 0)
        state->wm_base = wl_registry_bind(registry, name, &xdg_wm_base_interface, 1);
    else if (strcmp(interface, wp_presentation_interface.name) == 0) {
        state->presentation = wl_registry_bind(registry, name, &wp_presentation_interface,
                                               version < 2 ? version : 2);
        wp_presentation_add_listener(state->presentation, &presentation_listener, state);
    }
}

static void registry_remove(void *data, struct wl_registry *registry, uint32_t name)
{
    (void)data;
    (void)registry;
    (void)name;
}

static const struct wl_registry_listener registry_listener = {
    .global = registry_global,
    .global_remove = registry_remove,
};

static struct wl_buffer *make_buffer(struct client *state)
{
    int stride = WIDTH * 4;
    int size = stride * HEIGHT;
    int fd = memfd_create("wlframe", MFD_CLOEXEC);
    struct wl_shm_pool *pool;
    struct wl_buffer *buffer;
    uint32_t *pixels;
    int index;

    if (fd < 0 || ftruncate(fd, size) < 0)
        return NULL;
    pixels = mmap(NULL, (size_t)size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (pixels == MAP_FAILED) {
        close(fd);
        return NULL;
    }
    for (index = 0; index < WIDTH * HEIGHT; index++)
        pixels[index] = 0xff3366cc + (uint32_t)index;
    munmap(pixels, (size_t)size);
    pool = wl_shm_create_pool(state->shm, fd, size);
    buffer = wl_shm_pool_create_buffer(pool, 0, WIDTH, HEIGHT, stride, WL_SHM_FORMAT_ARGB8888);
    wl_shm_pool_destroy(pool);
    close(fd);
    return buffer;
}

static void render_frame(struct client *state)
{
    struct sample *sample;
    struct wl_callback *callback;

    if (state->issued >= state->max_frames) {
        state->done = 1;
        return;
    }
    sample = &state->samples[state->issued];
    sample->client = state;
    sample->has_cb = 0;
    sample->has_present = 0;

    wl_surface_attach(state->surface, state->buffer, 0, 0);
    wl_surface_damage_buffer(state->surface, 0, 0, WIDTH, HEIGHT);
    callback = wl_surface_frame(state->surface);
    wl_callback_add_listener(callback, &callback_listener, sample);
    if (state->presentation != NULL) {
        struct wp_presentation_feedback *feedback =
            wp_presentation_feedback(state->presentation, state->surface);
        wp_presentation_feedback_add_listener(feedback, &feedback_listener, sample);
    }
    wl_surface_commit(state->surface);
    state->issued++;
}

static int compare_double(const void *left, const void *right)
{
    double a = *(const double *)left;
    double b = *(const double *)right;
    return (a > b) - (a < b);
}

static double percentile(double *values, int count, int per_mille)
{
    return values[(count - 1) * per_mille / 1000];
}

static void report(struct client *state)
{
    int slots = state->callbacks > 0 ? state->callbacks : 1;
    double *cb_intervals = calloc((size_t)slots, sizeof(*cb_intervals));
    double *present_intervals = calloc((size_t)slots, sizeof(*present_intervals));
    double *vsync_error = calloc((size_t)slots, sizeof(*vsync_error));
    int cb_count = 0;
    int present_count = 0;
    double cb_sum = 0.0;
    double present_sum = 0.0;
    uint32_t prev_cb = 0;
    uint64_t prev_present = 0;
    uint32_t first_cb = 0;
    uint32_t last_cb = 0;
    uint64_t first_present = 0;
    uint64_t last_present = 0;
    uint64_t seq_first = 0;
    uint64_t seq_last = 0;
    int index;

    for (index = 0; index < state->issued; index++) {
        struct sample *sample = &state->samples[index];

        if (sample->has_cb) {
            if (first_cb == 0)
                first_cb = sample->cb_ms;
            if (prev_cb != 0) {
                cb_intervals[cb_count] = (double)(sample->cb_ms - prev_cb) * 1000.0;
                cb_sum += cb_intervals[cb_count];
                cb_count++;
            }
            prev_cb = sample->cb_ms;
            last_cb = sample->cb_ms;
        }
        if (sample->has_present) {
            if (first_present == 0)
                first_present = sample->present_ns;
            if (prev_present != 0) {
                present_intervals[present_count] = ((double)sample->present_ns - (double)prev_present) / 1000.0;
                present_sum += present_intervals[present_count];
                present_count++;
            }
            prev_present = sample->present_ns;
            last_present = sample->present_ns;
            if (seq_first == 0)
                seq_first = sample->seq;
            seq_last = sample->seq;
            state->refresh = sample->refresh;
            state->flags = sample->flags;
            if (state->refresh > 0) {
                uint64_t expected = first_present + (uint64_t)present_count * state->refresh;
                vsync_error[present_count] = ((double)sample->present_ns - (double)expected) / 1000.0;
            }
        }
    }

    printf("frames=%d\n", state->issued);
    printf("callbacks=%d\n", state->callbacks);
    printf("presented=%d\n", state->presented);
    printf("clock_id=%u\n", state->clock_id);
    printf("refresh_nsec=%u\n", state->refresh);
    printf("flags=%u\n", state->flags);
    printf("seq_start=%llu\n", (unsigned long long)seq_first);
    printf("seq_end=%llu\n", (unsigned long long)seq_last);
    printf("seq_span=%llu\n", (unsigned long long)(seq_last >= seq_first ? seq_last - seq_first + 1 : 0));
    if (cb_count > 0) {
        qsort(cb_intervals, (size_t)cb_count, sizeof(*cb_intervals), compare_double);
        printf("cb_interval_mean_us=%.3f\n", cb_sum / cb_count);
        printf("cb_interval_p50_us=%.3f\n", percentile(cb_intervals, cb_count, 500));
        printf("cb_interval_p90_us=%.3f\n", percentile(cb_intervals, cb_count, 900));
        printf("cb_rate_hz=%.3f\n", last_cb > first_cb ? (1000.0 * cb_count) / (double)(last_cb - first_cb) : 0.0);
    }
    if (present_count > 0) {
        double abs_sum = 0.0;
        int presented = present_count + 1;
        for (index = 0; index < presented; index++) {
            double magnitude = vsync_error[index] < 0.0 ? -vsync_error[index] : vsync_error[index];
            abs_sum += magnitude;
            vsync_error[index] = magnitude;
        }
        qsort(present_intervals, (size_t)present_count, sizeof(*present_intervals), compare_double);
        qsort(vsync_error, (size_t)presented, sizeof(*vsync_error), compare_double);
        printf("present_interval_mean_us=%.3f\n", present_sum / present_count);
        printf("present_interval_p50_us=%.3f\n", percentile(present_intervals, present_count, 500));
        printf("present_interval_p90_us=%.3f\n", percentile(present_intervals, present_count, 900));
        printf("present_rate_hz=%.3f\n", (double)present_count * 1e9 / ((double)last_present - (double)first_present));
        printf("vsync_error_mean_abs_us=%.3f\n", abs_sum / presented);
        printf("vsync_error_p50_abs_us=%.3f\n", percentile(vsync_error, presented, 500));
        printf("vsync_error_p90_abs_us=%.3f\n", percentile(vsync_error, presented, 900));
        printf("vsync_error_max_abs_us=%.3f\n", vsync_error[presented - 1]);
    }
    free(cb_intervals);
    free(present_intervals);
    free(vsync_error);
}

int main(int argc, char **argv)
{
    struct client state;
    uint64_t start;

    memset(&state, 0, sizeof(state));
    state.max_frames = argc > 1 ? atoi(argv[1]) : DEFAULT_FRAMES;
    if (state.max_frames <= 0)
        state.max_frames = DEFAULT_FRAMES;
    state.samples = calloc((size_t)state.max_frames, sizeof(*state.samples));
    if (state.samples == NULL) {
        fprintf(stderr, "wlframe: out of memory\n");
        return 2;
    }
    state.display = wl_display_connect(NULL);
    if (state.display == NULL) {
        fprintf(stderr, "wlframe: cannot connect to %s\n",
                getenv("WAYLAND_DISPLAY") != NULL ? getenv("WAYLAND_DISPLAY") : "(null)");
        return 2;
    }
    state.registry = wl_display_get_registry(state.display);
    wl_registry_add_listener(state.registry, &registry_listener, &state);
    if (wl_display_roundtrip(state.display) < 0 || wl_display_roundtrip(state.display) < 0) {
        fprintf(stderr, "wlframe: registry roundtrip failed\n");
        return 2;
    }
    if (state.compositor == NULL || state.shm == NULL || state.wm_base == NULL) {
        fprintf(stderr, "wlframe: missing wl_compositor/wl_shm/xdg_wm_base\n");
        return 2;
    }
    xdg_wm_base_add_listener(state.wm_base, &wm_listener, &state);
    state.surface = wl_compositor_create_surface(state.compositor);
    state.xdg_surface = xdg_wm_base_get_xdg_surface(state.wm_base, state.surface);
    xdg_surface_add_listener(state.xdg_surface, &surface_listener, &state);
    state.toplevel = xdg_surface_get_toplevel(state.xdg_surface);
    xdg_toplevel_add_listener(state.toplevel, &toplevel_listener, &state);
    xdg_toplevel_set_title(state.toplevel, "wlframe");
    state.buffer = make_buffer(&state);
    if (state.buffer == NULL) {
        fprintf(stderr, "wlframe: cannot create wl_shm buffer\n");
        return 2;
    }
    wl_surface_commit(state.surface);

    while (!state.configured && !state.done) {
        if (wl_display_dispatch(state.display) < 0) {
            fprintf(stderr, "wlframe: dispatch failed before configure\n");
            return 2;
        }
    }
    render_frame(&state);

    start = now_ms();
    while (!state.done) {
        struct pollfd pfd;
        int ready;

        if (now_ms() - start > TOTAL_TIMEOUT_MS) {
            fprintf(stderr, "wlframe: timed out after %d callbacks\n", state.callbacks);
            state.failed = 1;
            break;
        }
        if (wl_display_flush(state.display) < 0 && errno != EAGAIN) {
            fprintf(stderr, "wlframe: flush failed: %s\n", strerror(errno));
            state.failed = 1;
            break;
        }
        pfd.fd = wl_display_get_fd(state.display);
        pfd.events = POLLIN;
        pfd.revents = 0;
        ready = poll(&pfd, 1, DISPATCH_TIMEOUT_MS);
        if (ready < 0 && errno == EINTR)
            continue;
        if (ready <= 0) {
            if (state.callbacks == 0) {
                fprintf(stderr, "wlframe: no frame callback within timeout\n");
                state.failed = 1;
            }
            break;
        }
        if (wl_display_dispatch(state.display) < 0) {
            fprintf(stderr, "wlframe: dispatch failed: %s\n", strerror(errno));
            state.failed = 1;
            break;
        }
    }

    report(&state);
    return state.failed ? 1 : 0;
}
