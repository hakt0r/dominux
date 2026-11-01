#define _GNU_SOURCE

#include "wayland.h"
#include "protocol/wl_bind.h"
#include "protocol/fractional-scale-v1-server-protocol.h"
#include "protocol/linux-dmabuf-unstable-v1-server-protocol.h"
#include "protocol/viewporter-server-protocol.h"
#include "protocol/xdg-decoration-unstable-v1-server-protocol.h"
#include "protocol/xdg-shell-server-protocol.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

#define UNUSED(value) ((void)(value))

#define DXWL_SEAT_ID 1
#define DXWL_EVENT_SLOTS 256
#define DXWL_NO_PENDING (-2)
#define DXWL_PATH_MAX 512
#define DXWL_NAME_MAX 128

#define DXWL_SEAT_CAPS (WL_SEAT_CAPABILITY_POINTER | WL_SEAT_CAPABILITY_KEYBOARD)
#define DXWL_MIME_COUNT 16
#define DXWL_MIME_LEN 128
#define DXWL_FORMATS 2
#define DXWL_STATES_MAX 2
#define DXWL_REFRESH_MHZ 60000
#define DXWL_SCALE_DEFAULT 120
#define DXWL_DECORATION_SERVER 1
#define DXWL_DECORATION_CLIENT 2

#define DXWL_DRM_FORMAT_ARGB8888 0x34325241u
#define DXWL_DRM_FORMAT_XRGB8888 0x34325258u
#define DXWL_DRM_MOD_LINEAR 0ULL
#define DXWL_DRM_MOD_INVALID 0x00ffffffffffffffULL
#define DXWL_DMABUF_FORMATS 2
#define DXWL_DMABUF_MODIFIERS 2
#define DXWL_DMABUF_PLANES 4

/* wp_presentation v2, spelled out here so the host needs no extra object. */
extern const struct wl_interface dxwl_presentation_feedback_interface;

static const struct wl_interface *dxwl_presentation_types[] = {
    NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    &dxwl_iface_surface, &dxwl_presentation_feedback_interface, &dxwl_iface_output,
};

static const struct wl_message dxwl_presentation_requests[] = {
    { "destroy", "", dxwl_presentation_types + 0 },
    { "feedback", "on", dxwl_presentation_types + 7 },
};

static const struct wl_message dxwl_presentation_events[] = {
    { "clock_id", "u", dxwl_presentation_types + 0 },
};

const struct wl_interface wp_presentation_interface = {
    "wp_presentation", 2,
    2, dxwl_presentation_requests,
    1, dxwl_presentation_events,
};

static const struct wl_message dxwl_presentation_feedback_events[] = {
    { "sync_output", "o", dxwl_presentation_types + 9 },
    { "presented", "uuuuuuu", dxwl_presentation_types + 0 },
    { "discarded", "", dxwl_presentation_types + 0 },
};

const struct wl_interface dxwl_presentation_feedback_interface = {
    "wp_presentation_feedback", 2,
    0, NULL,
    3, dxwl_presentation_feedback_events,
};

struct dxwl_sink {
    dxwl_event_cb cb;
    void *user;
};

struct dxwl_client {
    int32_t id;
    struct wl_client *client;
    struct wl_listener destroy;
    struct dxwl_client *next;
};

struct dxwl_pool {
    struct wl_resource *resource;
    void *data;
    size_t size;
    int references;
    struct dxwl_pool *next;
};

struct dxwl_buffer {
    int32_t id;
    struct wl_resource *resource;
    struct dxwl_pool *pool;
    size_t offset;
    uint32_t width, height, stride, format;
    int dmabuf_fd;
    struct dxwl_buffer *next;
};

struct dxwl_plane {
    int32_t fd;
    uint32_t offset;
    uint32_t stride;
    uint64_t modifier;
};

struct dxwl_params {
    struct dxwl_plane planes[DXWL_DMABUF_PLANES];
    uint32_t seen;
    int consumed;
};

struct dxwl_positioner {
    int32_t anchor_x, anchor_y;
    int32_t width, height;
    int32_t offset_x, offset_y;
};

struct dxwl_callback {
    int32_t id;
    struct wl_resource *resource;
    int32_t surface;
    struct dxwl_callback *next;
};

struct dxwl_presentation_feedback {
    int32_t id;
    struct wl_resource *resource;
    int32_t surface;
    struct dxwl_presentation_feedback *next;
};

struct dxwl_surface {
    int32_t id;
    struct wl_client *client;
    int32_t client_id;
    struct wl_resource *resource;
    struct wl_resource *xdg_surface;
    struct wl_resource *toplevel;
    struct wl_resource *subsurface;
    struct wl_resource *popup;
    struct wl_resource *viewport;
    struct wl_resource *fractional_scale;
    struct wl_resource *decoration;
    int32_t parent;
    int32_t popup_parent;
    int32_t popup_x, popup_y;
    uint32_t popup_width, popup_height;
    int32_t sub_x, sub_y;
    int32_t scale;
    int32_t decoration_mode;
    int popup_done;
    int32_t pending_buffer;
    int32_t current_buffer;
    int dead;
    struct dxwl_surface *next;
};

struct dxwl_keyboard {
    struct wl_resource *resource;
    struct dxwl_keyboard *next;
};

struct dxwl_pointer {
    struct wl_resource *resource;
    struct dxwl_pointer *next;
};

struct dxwl_output_resource {
    struct wl_resource *resource;
    struct dxwl_output_resource *next;
};

struct dxwl_seat {
    int32_t id;
    struct dxwl_keyboard *keyboards;
    struct dxwl_pointer *pointers;
    struct wl_client *keyboard_focus;
    struct wl_client *pointer_focus;
    char *keymap;
    size_t keymap_len;
};

struct dxwl_data_source {
    int32_t id;
    int32_t seat;
    int host;
    struct wl_client *client;
    struct wl_resource *resource;
    char mimes[DXWL_MIME_COUNT][DXWL_MIME_LEN];
    int mime_count;
    struct dxwl_data_source *next;
};

struct dxwl_data_offer {
    int32_t id;
    int32_t source;
    struct wl_client *client;
    struct wl_resource *resource;
    struct wl_resource *device;
    struct dxwl_data_offer *next;
};

struct dxwl_data_device {
    struct wl_client *client;
    struct wl_resource *resource;
    struct dxwl_data_device *next;
};

struct dxwl_data_token {
    int32_t token;
    int fd;
    struct dxwl_data_token *next;
};

struct dxwl_host {
    struct dxwl_sink sink;
    struct wl_display *display;
    struct wl_event_loop *loop;
    struct wl_listener client_created;
    char socket_path[DXWL_PATH_MAX];
    struct dxwl_client *clients;
    struct dxwl_surface *surfaces;
    struct dxwl_buffer *buffers;
    struct dxwl_pool *pools;
    struct dxwl_callback *callbacks;
    struct dxwl_presentation_feedback *feedbacks;
    struct dxwl_output_resource *outputs;
    struct dxwl_data_source *sources;
    struct dxwl_data_offer *offers;
    struct dxwl_data_device *devices;
    struct dxwl_data_token *tokens;
    int32_t current_source;
    int32_t selection_offer;
    dxwl_event events[DXWL_EVENT_SLOTS];
    int32_t next_event;
    struct dxwl_seat seat;
    int32_t next_client;
    int32_t next_surface;
    int32_t next_buffer;
    int32_t next_callback;
    int32_t next_presentation;
    int32_t next_source;
    int32_t next_offer;
    int32_t next_token;
    int32_t out_width;
    int32_t out_height;
    int32_t out_scale;
    char out_name[DXWL_NAME_MAX];
    char out_make[DXWL_NAME_MAX];
    char out_model[DXWL_NAME_MAX];
};

static struct dxwl_host host;

static void popup_closed(struct dxwl_surface *surface);
static void clear_data_state(void);
static void bind_data_device_manager(struct wl_client *client, void *data, uint32_t version,
                                     uint32_t id);

/* --- event sink ----------------------------------------------------------- */

static void set_text(dxwl_event *event, const char *text)
{
    size_t index = 0;

    if (text == NULL)
        return;
    while (index + 1 < DXWL_TEXT && text[index] != '\0') {
        char letter = text[index];

        event->text[index] = letter == '\n' || letter == '\r' ? ' ' : letter;
        index++;
    }
    event->text[index] = '\0';
}

/* rt:ffi delivers callbacks after dxwl_dispatch returns, so an event must
 * outlive the emitting stack frame. Keep a ring the JS side drains every tick;
 * one dispatch cannot realistically emit more than 256 events. */
static void emit_record(dxwl_event *event)
{
    dxwl_event *stored;

    if (host.sink.cb == NULL)
        return;
    stored = &host.events[host.next_event];
    host.next_event = (host.next_event + 1) % DXWL_EVENT_SLOTS;
    *stored = *event;
    host.sink.cb(host.sink.user, stored);
}

static void emit_event(int32_t type, int32_t a, int32_t b)
{
    dxwl_event event;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = a;
    event.b = b;
    event.fd = -1;
    emit_record(&event);
}

static void emit_event4(int32_t type, int32_t a, int32_t b, int32_t c, int32_t d)
{
    dxwl_event event;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = a;
    event.b = b;
    event.c = c;
    event.d = d;
    event.fd = -1;
    emit_record(&event);
}

static void emit_text(int32_t type, int32_t a, const char *text)
{
    dxwl_event event;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = a;
    event.fd = -1;
    set_text(&event, text);
    emit_record(&event);
}

/* Mime lists are newline separated on the wire, so they bypass set_text(). */
static void emit_mime_event(int32_t type, int32_t a, int32_t b, const char *text)
{
    dxwl_event event;
    size_t index = 0;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = a;
    event.b = b;
    event.fd = -1;
    if (text != NULL)
        while (index + 1 < DXWL_TEXT && text[index] != '\0') {
            event.text[index] = text[index];
            index++;
        }
    event.text[index] = '\0';
    emit_record(&event);
}

static void emit_buffer(int32_t type, int32_t surface, struct dxwl_buffer *buffer)
{
    dxwl_event event;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = surface;
    event.b = buffer == NULL ? -1 : buffer->id;
    event.fd = -1;
    if (buffer != NULL) {
        event.width = buffer->width;
        event.height = buffer->height;
        event.stride = buffer->stride;
        event.format = buffer->format;
    }
    emit_record(&event);
}

static void post_error(struct wl_resource *resource, uint32_t code, const char *message)
{
    emit_text(DXWL_EV_ERROR, (int32_t)code, message);
    wl_resource_post_error(resource, code, "%s", message);
}

/* --- object tables -------------------------------------------------------- */

static struct dxwl_surface *find_surface(int32_t id)
{
    struct dxwl_surface *surface;

    for (surface = host.surfaces; surface != NULL; surface = surface->next)
        if (surface->id == id && !surface->dead)
            return surface;
    return NULL;
}

static struct dxwl_buffer *find_buffer(int32_t id)
{
    struct dxwl_buffer *buffer;

    for (buffer = host.buffers; buffer != NULL; buffer = buffer->next)
        if (buffer->id == id)
            return buffer;
    return NULL;
}

static struct dxwl_callback *find_callback(int32_t id)
{
    struct dxwl_callback *callback;

    for (callback = host.callbacks; callback != NULL; callback = callback->next)
        if (callback->id == id)
            return callback;
    return NULL;
}

static struct dxwl_presentation_feedback *find_feedback(int32_t id)
{
    struct dxwl_presentation_feedback *feedback;

    for (feedback = host.feedbacks; feedback != NULL; feedback = feedback->next)
        if (feedback->id == id)
            return feedback;
    return NULL;
}

static int32_t client_id_for(struct wl_client *client)
{
    struct dxwl_client *entry;

    for (entry = host.clients; entry != NULL; entry = entry->next)
        if (entry->client == client)
            return entry->id;
    return -1;
}

static void unlink_surface(struct dxwl_surface *surface)
{
    struct dxwl_surface **link = &host.surfaces;

    while (*link != NULL && *link != surface)
        link = &(*link)->next;
    if (*link != NULL)
        *link = surface->next;
    surface->next = NULL;
}

static void unlink_buffer(struct dxwl_buffer *buffer)
{
    struct dxwl_buffer **link = &host.buffers;

    while (*link != NULL && *link != buffer)
        link = &(*link)->next;
    if (*link != NULL)
        *link = buffer->next;
    buffer->next = NULL;
}

static void unlink_pool(struct dxwl_pool *pool)
{
    struct dxwl_pool **link = &host.pools;

    while (*link != NULL && *link != pool)
        link = &(*link)->next;
    if (*link != NULL)
        *link = pool->next;
    pool->next = NULL;
}

static void unlink_callback(struct dxwl_callback *callback)
{
    struct dxwl_callback **link = &host.callbacks;

    while (*link != NULL && *link != callback)
        link = &(*link)->next;
    if (*link != NULL)
        *link = callback->next;
    callback->next = NULL;
}

static void unlink_feedback(struct dxwl_presentation_feedback *feedback)
{
    struct dxwl_presentation_feedback **link = &host.feedbacks;

    while (*link != NULL && *link != feedback)
        link = &(*link)->next;
    if (*link != NULL)
        *link = feedback->next;
    feedback->next = NULL;
}

static void drop_pool_reference(struct dxwl_pool *pool)
{
    if (pool == NULL || --pool->references > 0)
        return;
    unlink_pool(pool);
    if (pool->data != NULL)
        munmap(pool->data, pool->size);
    free(pool);
}

/* --- wl_surface ----------------------------------------------------------- */

static void callback_destroyed(struct wl_resource *resource)
{
    struct dxwl_callback *callback = wl_resource_get_user_data(resource);

    if (callback == NULL)
        return;
    unlink_callback(callback);
    free(callback);
}

static void feedback_destroyed(struct wl_resource *resource)
{
    struct dxwl_presentation_feedback *feedback = wl_resource_get_user_data(resource);

    if (feedback == NULL)
        return;
    unlink_feedback(feedback);
    free(feedback);
}

static void detach_children(struct dxwl_surface *surface)
{
    struct dxwl_surface *child;

    for (child = host.surfaces; child != NULL; child = child->next) {
        if (child->parent != surface->id)
            continue;
        child->parent = -1;
        if (child->subsurface != NULL)
            wl_resource_set_user_data(child->subsurface, NULL);
        child->subsurface = NULL;
    }
}

static void detach_popups(struct dxwl_surface *surface)
{
    struct dxwl_surface *popup;

    for (popup = host.surfaces; popup != NULL; popup = popup->next) {
        if (popup->popup_parent != surface->id || popup->popup == NULL)
            continue;
        xdg_popup_send_popup_done(popup->popup);
        wl_resource_destroy(popup->popup);
    }
}

static void drop_surface_roles(struct dxwl_surface *surface)
{
    if (surface->subsurface != NULL)
        wl_resource_destroy(surface->subsurface);
    if (surface->popup != NULL)
        wl_resource_destroy(surface->popup);
    if (surface->decoration != NULL)
        wl_resource_destroy(surface->decoration);
    if (surface->fractional_scale != NULL)
        wl_resource_destroy(surface->fractional_scale);
    if (surface->viewport != NULL)
        wl_resource_destroy(surface->viewport);
}

static void surface_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_callback *callback;
    struct dxwl_callback *next;

    if (surface == NULL)
        return;
    if (!surface->dead)
        emit_event(DXWL_EV_SURFACE_DEL, surface->id, 0);
    surface->dead = 1;
    unlink_surface(surface);
    detach_children(surface);
    detach_popups(surface);
    drop_surface_roles(surface);
    if (surface->toplevel != NULL)
        wl_resource_set_user_data(surface->toplevel, NULL);
    if (surface->xdg_surface != NULL)
        wl_resource_set_user_data(surface->xdg_surface, NULL);
    for (callback = host.callbacks; callback != NULL; callback = next) {
        next = callback->next;
        if (callback->surface == surface->id)
            wl_resource_destroy(callback->resource);
    }
    free(surface);
}

static void surface_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void surface_attach(struct wl_client *client, struct wl_resource *resource,
                           struct wl_resource *buffer, int32_t x, int32_t y)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_buffer *entry = buffer == NULL ? NULL : wl_resource_get_user_data(buffer);

    UNUSED(client);
    UNUSED(x);
    UNUSED(y);
    if (surface == NULL)
        return;
    surface->pending_buffer = entry == NULL ? -1 : entry->id;
    if (entry != NULL)
        emit_buffer(DXWL_EV_BUFFER, surface->id, entry);
}

static void ignore_one_uint(struct wl_client *client, struct wl_resource *resource, uint32_t value)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(value);
}

static void ignore_four_ints(struct wl_client *client, struct wl_resource *resource,
                             int32_t a, int32_t b, int32_t c, int32_t d)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(a);
    UNUSED(b);
    UNUSED(c);
    UNUSED(d);
}

static void surface_frame(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_callback *callback;

    if (surface == NULL)
        return;
    callback = calloc(1, sizeof(*callback));
    if (callback == NULL)
        return;
    callback->id = host.next_callback++;
    callback->surface = surface->id;
    callback->resource = wl_resource_create(client, &dxwl_iface_callback,
                                            wl_resource_get_version(resource), id);
    if (callback->resource == NULL) {
        free(callback);
        return;
    }
    wl_resource_set_implementation(callback->resource, NULL, callback, callback_destroyed);
    callback->next = host.callbacks;
    host.callbacks = callback;
    emit_event(DXWL_EV_FRAME, surface->id, callback->id);
}

static void ignore_region(struct wl_client *client, struct wl_resource *resource,
                          struct wl_resource *region)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(region);
}

static void surface_commit(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_buffer *buffer;

    UNUSED(client);
    if (surface == NULL)
        return;
    if (surface->pending_buffer != DXWL_NO_PENDING)
        surface->current_buffer = surface->pending_buffer;
    surface->pending_buffer = DXWL_NO_PENDING;
    buffer = find_buffer(surface->current_buffer);
    emit_buffer(DXWL_EV_COMMIT, surface->id, buffer);
}

static void ignore_one_int(struct wl_client *client, struct wl_resource *resource, int32_t value)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(value);
}

static const struct wl_surface_interface surface_implementation = {
    .destroy = surface_destroy,
    .attach = surface_attach,
    .damage = ignore_four_ints,
    .frame = surface_frame,
    .set_opaque_region = ignore_region,
    .set_input_region = ignore_region,
    .commit = surface_commit,
    .set_buffer_transform = ignore_one_int,
    .set_buffer_scale = ignore_one_int,
    .damage_buffer = ignore_four_ints,
};

/* --- wl_region ------------------------------------------------------------ */

static void region_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_region_interface region_implementation = {
    .destroy = region_destroy,
    .add = ignore_four_ints,
    .subtract = ignore_four_ints,
};

/* --- wl_compositor -------------------------------------------------------- */

static void compositor_create_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_surface *surface = calloc(1, sizeof(*surface));

    if (surface == NULL)
        return;
    surface->id = host.next_surface++;
    surface->client = client;
    surface->client_id = client_id_for(client);
    surface->pending_buffer = DXWL_NO_PENDING;
    surface->current_buffer = -1;
    surface->parent = -1;
    surface->popup_parent = -1;
    surface->scale = DXWL_SCALE_DEFAULT;
    surface->decoration_mode = DXWL_DECORATION_SERVER;
    surface->resource = wl_resource_create(client, &dxwl_iface_surface,
                                           wl_resource_get_version(resource), id);
    if (surface->resource == NULL) {
        free(surface);
        return;
    }
    wl_resource_set_implementation(surface->resource, &surface_implementation, surface,
                                   surface_destroyed);
    surface->next = host.surfaces;
    host.surfaces = surface;
    emit_event(DXWL_EV_SURFACE_NEW, surface->id, surface->client_id);
}

static void compositor_create_region(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct wl_resource *region = wl_resource_create(client, &dxwl_iface_region,
                                                    wl_resource_get_version(resource), id);

    if (region != NULL)
        wl_resource_set_implementation(region, &region_implementation, NULL, NULL);
}

static const struct wl_compositor_interface compositor_implementation = {
    .create_surface = compositor_create_surface,
    .create_region = compositor_create_region,
};

static void bind_compositor(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &dxwl_iface_compositor,
                                                      (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &compositor_implementation, NULL, NULL);
}

/* --- wl_buffer ------------------------------------------------------------ */

static void buffer_destroyed(struct wl_resource *resource)
{
    struct dxwl_buffer *buffer = wl_resource_get_user_data(resource);
    struct dxwl_surface *surface;

    if (buffer == NULL)
        return;
    for (surface = host.surfaces; surface != NULL; surface = surface->next) {
        if (surface->pending_buffer == buffer->id)
            surface->pending_buffer = DXWL_NO_PENDING;
        if (surface->current_buffer == buffer->id)
            surface->current_buffer = -1;
    }
    emit_event(DXWL_EV_BUFFER_GONE, buffer->id, 0);
    unlink_buffer(buffer);
    drop_pool_reference(buffer->pool);
    if (buffer->dmabuf_fd >= 0)
        close(buffer->dmabuf_fd);
    free(buffer);
}

static void buffer_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_buffer_interface buffer_implementation = {
    .destroy = buffer_destroy,
};

/* --- wl_shm pool and buffers ---------------------------------------------- */

static void pool_destroyed(struct wl_resource *resource)
{
    struct dxwl_pool *pool = wl_resource_get_user_data(resource);

    if (pool == NULL)
        return;
    pool->resource = NULL;
    drop_pool_reference(pool);
}

static void pool_create_buffer(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                               int32_t offset, int32_t width, int32_t height, int32_t stride,
                               uint32_t format)
{
    struct dxwl_pool *pool = wl_resource_get_user_data(resource);
    struct dxwl_buffer *buffer;

    if (pool == NULL)
        return;
    if (format != WL_SHM_FORMAT_ARGB8888 && format != WL_SHM_FORMAT_XRGB8888) {
        post_error(resource, WL_SHM_ERROR_INVALID_FORMAT, "unsupported shm format");
        return;
    }
    if (width <= 0 || height <= 0 || stride < width * 4 || offset < 0) {
        post_error(resource, WL_SHM_ERROR_INVALID_STRIDE, "bad shm buffer");
        return;
    }
    buffer = calloc(1, sizeof(*buffer));
    if (buffer == NULL)
        return;
    buffer->id = host.next_buffer++;
    buffer->pool = pool;
    buffer->dmabuf_fd = -1;
    pool->references++;
    buffer->offset = (size_t)offset;
    buffer->width = (uint32_t)width;
    buffer->height = (uint32_t)height;
    buffer->stride = (uint32_t)stride;
    buffer->format = format;
    buffer->resource = wl_resource_create(client, &dxwl_iface_buffer,
                                          wl_resource_get_version(resource), id);
    if (buffer->resource == NULL) {
        drop_pool_reference(pool);
        free(buffer);
        return;
    }
    wl_resource_set_implementation(buffer->resource, &buffer_implementation, buffer,
                                   buffer_destroyed);
    buffer->next = host.buffers;
    host.buffers = buffer;
}

static void pool_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void pool_resize(struct wl_client *client, struct wl_resource *resource, int32_t size)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(size);
}

static const struct wl_shm_pool_interface pool_implementation = {
    .create_buffer = pool_create_buffer,
    .destroy = pool_destroy,
    .resize = pool_resize,
};

static void shm_create_pool(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                            int32_t fd, int32_t size)
{
    struct dxwl_pool *pool;
    void *data;

    if (size <= 0) {
        close(fd);
        post_error(resource, WL_SHM_ERROR_INVALID_FD, "empty shm pool");
        return;
    }
    data = mmap(NULL, (size_t)size, PROT_READ, MAP_SHARED, fd, 0);
    close(fd);
    if (data == MAP_FAILED) {
        post_error(resource, WL_SHM_ERROR_INVALID_FD, "shm pool mmap failed");
        return;
    }
    pool = calloc(1, sizeof(*pool));
    if (pool == NULL) {
        munmap(data, (size_t)size);
        return;
    }
    pool->data = data;
    pool->size = (size_t)size;
    pool->references = 1;
    pool->resource = wl_resource_create(client, &dxwl_iface_shm_pool,
                                        wl_resource_get_version(resource), id);
    if (pool->resource == NULL) {
        munmap(data, (size_t)size);
        free(pool);
        return;
    }
    wl_resource_set_implementation(pool->resource, &pool_implementation, pool, pool_destroyed);
    pool->next = host.pools;
    host.pools = pool;
}

static const struct wl_shm_interface shm_implementation = {
    .create_pool = shm_create_pool,
};

static void bind_shm(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    static const uint32_t formats[DXWL_FORMATS] = { WL_SHM_FORMAT_ARGB8888, WL_SHM_FORMAT_XRGB8888 };
    struct wl_resource *resource = wl_resource_create(client, &dxwl_iface_shm, (int)version, id);
    int index;

    UNUSED(data);
    if (resource == NULL)
        return;
    wl_resource_set_implementation(resource, &shm_implementation, NULL, NULL);
    for (index = 0; index < DXWL_FORMATS; index++)
        wl_shm_send_format(resource, formats[index]);
}

/* --- zwp_linux_dmabuf_v1 -------------------------------------------------- */

static const uint32_t dmabuf_formats[DXWL_DMABUF_FORMATS] = {
    DXWL_DRM_FORMAT_ARGB8888,
    DXWL_DRM_FORMAT_XRGB8888,
};

static const uint64_t dmabuf_modifiers[DXWL_DMABUF_MODIFIERS] = {
    DXWL_DRM_MOD_LINEAR,
    DXWL_DRM_MOD_INVALID,
};

static struct dxwl_params *params_of(struct wl_resource *resource)
{
    return wl_resource_get_user_data(resource);
}

static void params_destroyed(struct wl_resource *resource)
{
    struct dxwl_params *params = params_of(resource);
    uint32_t index;

    if (params == NULL)
        return;
    for (index = 0; index < DXWL_DMABUF_PLANES; index++)
        if (params->planes[index].fd >= 0)
            close(params->planes[index].fd);
    free(params);
}

static void params_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void params_add(struct wl_client *client, struct wl_resource *resource, int32_t fd,
                       uint32_t plane_idx, uint32_t offset, uint32_t stride, uint32_t modifier_hi,
                       uint32_t modifier_lo)
{
    struct dxwl_params *params = params_of(resource);

    UNUSED(client);
    if (params == NULL) {
        close(fd);
        return;
    }
    if (params->consumed) {
        close(fd);
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_ALREADY_USED, "params already used");
        return;
    }
    if (plane_idx >= DXWL_DMABUF_PLANES) {
        close(fd);
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_PLANE_IDX, "plane index out of range");
        return;
    }
    if ((params->seen & (1u << plane_idx)) != 0) {
        close(fd);
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_PLANE_SET, "plane already set");
        return;
    }
    params->planes[plane_idx].fd = fd;
    params->planes[plane_idx].offset = offset;
    params->planes[plane_idx].stride = stride;
    params->planes[plane_idx].modifier = ((uint64_t)modifier_hi << 32) | modifier_lo;
    params->seen |= 1u << plane_idx;
}

static int dmabuf_format_supported(uint32_t format)
{
    uint32_t index;

    for (index = 0; index < DXWL_DMABUF_FORMATS; index++)
        if (dmabuf_formats[index] == format)
            return 1;
    return 0;
}

static int dmabuf_modifier_supported(uint64_t modifier)
{
    uint32_t index;

    for (index = 0; index < DXWL_DMABUF_MODIFIERS; index++)
        if (dmabuf_modifiers[index] == modifier)
            return 1;
    return 0;
}

static struct dxwl_buffer *dmabuf_buffer_new(struct wl_client *client, struct wl_resource *resource,
                                             struct dxwl_params *params, uint32_t id, int32_t width,
                                             int32_t height, uint32_t format)
{
    struct dxwl_plane *plane = &params->planes[0];
    struct dxwl_buffer *buffer;

    params->consumed = 1;
    if ((params->seen & 1u) == 0 || width <= 0 || height <= 0) {
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_INCOMPLETE, "incomplete dmabuf buffer");
        return NULL;
    }
    if (!dmabuf_format_supported(format)) {
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_INVALID_FORMAT, "unsupported dmabuf format");
        return NULL;
    }
    if (!dmabuf_modifier_supported(plane->modifier)) {
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_INVALID_FORMAT,
                   "unsupported dmabuf modifier");
        return NULL;
    }
    buffer = calloc(1, sizeof(*buffer));
    if (buffer == NULL) {
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_INVALID_WL_BUFFER, "out of memory");
        return NULL;
    }
    buffer->id = host.next_buffer++;
    buffer->pool = NULL;
    buffer->dmabuf_fd = plane->fd;
    plane->fd = -1;
    buffer->offset = plane->offset;
    buffer->width = (uint32_t)width;
    buffer->height = (uint32_t)height;
    buffer->stride = plane->stride;
    buffer->format = format;
    buffer->resource = wl_resource_create(client, &dxwl_iface_buffer, wl_resource_get_version(resource), id);
    if (buffer->resource == NULL) {
        close(buffer->dmabuf_fd);
        free(buffer);
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_INVALID_WL_BUFFER, "cannot create wl_buffer");
        return NULL;
    }
    wl_resource_set_implementation(buffer->resource, &buffer_implementation, buffer, buffer_destroyed);
    buffer->next = host.buffers;
    host.buffers = buffer;
    return buffer;
}

static void params_create(struct wl_client *client, struct wl_resource *resource, int32_t width,
                          int32_t height, uint32_t format, uint32_t flags)
{
    struct dxwl_params *params = params_of(resource);
    struct dxwl_buffer *buffer;

    UNUSED(flags);
    if (params == NULL)
        return;
    buffer = dmabuf_buffer_new(client, resource, params, 0, width, height, format);
    if (buffer == NULL) {
        zwp_linux_buffer_params_v1_send_failed(resource);
        return;
    }
    zwp_linux_buffer_params_v1_send_created(resource, buffer->resource);
}

static void params_create_immed(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                int32_t width, int32_t height, uint32_t format, uint32_t flags)
{
    struct dxwl_params *params = params_of(resource);

    UNUSED(flags);
    if (params == NULL)
        return;
    dmabuf_buffer_new(client, resource, params, id, width, height, format);
}

static const struct zwp_linux_buffer_params_v1_interface params_implementation = {
    .destroy = params_destroy,
    .add = params_add,
    .create = params_create,
    .create_immed = params_create_immed,
};

static void dmabuf_create_params(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_params *params = calloc(1, sizeof(*params));
    struct wl_resource *params_resource;
    uint32_t index;

    if (params == NULL)
        return;
    for (index = 0; index < DXWL_DMABUF_PLANES; index++)
        params->planes[index].fd = -1;
    params_resource = wl_resource_create(client, &zwp_linux_buffer_params_v1_interface,
                                         wl_resource_get_version(resource), id);
    if (params_resource == NULL) {
        free(params);
        return;
    }
    wl_resource_set_implementation(params_resource, &params_implementation, params, params_destroyed);
}

static void dmabuf_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct zwp_linux_dmabuf_v1_interface dmabuf_implementation = {
    .destroy = dmabuf_destroy,
    .create_params = dmabuf_create_params,
};

static void bind_dmabuf(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &zwp_linux_dmabuf_v1_interface,
                                                      (int)version, id);
    uint32_t format_index;
    uint32_t modifier_index;

    UNUSED(data);
    if (resource == NULL)
        return;
    wl_resource_set_implementation(resource, &dmabuf_implementation, NULL, NULL);
    for (format_index = 0; format_index < DXWL_DMABUF_FORMATS; format_index++) {
        zwp_linux_dmabuf_v1_send_format(resource, dmabuf_formats[format_index]);
        if (version < ZWP_LINUX_DMABUF_V1_MODIFIER_SINCE_VERSION)
            continue;
        for (modifier_index = 0; modifier_index < DXWL_DMABUF_MODIFIERS; modifier_index++)
            zwp_linux_dmabuf_v1_send_modifier(resource, dmabuf_formats[format_index],
                                              (uint32_t)(dmabuf_modifiers[modifier_index] >> 32),
                                              (uint32_t)dmabuf_modifiers[modifier_index]);
    }
}

/* --- wl_seat, wl_keyboard, wl_pointer ------------------------------------- */

static void keyboard_destroyed(struct wl_resource *resource)
{
    struct dxwl_keyboard *keyboard = wl_resource_get_user_data(resource);
    struct dxwl_keyboard **link = &host.seat.keyboards;

    if (keyboard == NULL)
        return;
    while (*link != NULL && *link != keyboard)
        link = &(*link)->next;
    if (*link != NULL)
        *link = keyboard->next;
    free(keyboard);
}

static void keyboard_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_keyboard_interface keyboard_implementation = {
    .release = keyboard_release,
};

static void pointer_destroyed(struct wl_resource *resource)
{
    struct dxwl_pointer *pointer = wl_resource_get_user_data(resource);
    struct dxwl_pointer **link = &host.seat.pointers;

    if (pointer == NULL)
        return;
    while (*link != NULL && *link != pointer)
        link = &(*link)->next;
    if (*link != NULL)
        *link = pointer->next;
    free(pointer);
}

static void pointer_set_cursor(struct wl_client *client, struct wl_resource *resource,
                               uint32_t serial, struct wl_resource *surface, int32_t x, int32_t y)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(serial);
    UNUSED(surface);
    UNUSED(x);
    UNUSED(y);
}

static void pointer_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_pointer_interface pointer_implementation = {
    .set_cursor = pointer_set_cursor,
    .release = pointer_release,
};

static void seat_get_pointer(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_pointer *pointer = calloc(1, sizeof(*pointer));

    if (pointer == NULL)
        return;
    pointer->resource = wl_resource_create(client, &dxwl_iface_pointer,
                                           wl_resource_get_version(resource), id);
    if (pointer->resource == NULL) {
        free(pointer);
        return;
    }
    wl_resource_set_implementation(pointer->resource, &pointer_implementation, pointer,
                                   pointer_destroyed);
    pointer->next = host.seat.pointers;
    host.seat.pointers = pointer;
    emit_event(DXWL_EV_POINTER, host.seat.id, 0);
}

static void send_keymap(struct dxwl_keyboard *keyboard)
{
    void *map;
    int fd;

    if (host.seat.keymap == NULL || host.seat.keymap_len == 0)
        return;
    fd = memfd_create("dominux-keymap", MFD_CLOEXEC);
    if (fd < 0)
        return;
    if (ftruncate(fd, (off_t)host.seat.keymap_len) != 0) {
        close(fd);
        return;
    }
    map = mmap(NULL, host.seat.keymap_len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (map == MAP_FAILED) {
        close(fd);
        return;
    }
    memcpy(map, host.seat.keymap, host.seat.keymap_len);
    munmap(map, host.seat.keymap_len);
    wl_keyboard_send_keymap(keyboard->resource, WL_KEYBOARD_KEYMAP_FORMAT_XKB_V1, fd,
                            (uint32_t)host.seat.keymap_len);
    close(fd);
}

static void seat_get_keyboard(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_keyboard *keyboard = calloc(1, sizeof(*keyboard));

    if (keyboard == NULL)
        return;
    keyboard->resource = wl_resource_create(client, &dxwl_iface_keyboard,
                                            wl_resource_get_version(resource), id);
    if (keyboard->resource == NULL) {
        free(keyboard);
        return;
    }
    wl_resource_set_implementation(keyboard->resource, &keyboard_implementation, keyboard,
                                   keyboard_destroyed);
    keyboard->next = host.seat.keyboards;
    host.seat.keyboards = keyboard;
    send_keymap(keyboard);
    emit_event(DXWL_EV_KEYBOARD, host.seat.id, 0);
}

static void seat_get_touch(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    UNUSED(client);
    UNUSED(id);
    post_error(resource, WL_SEAT_ERROR_MISSING_CAPABILITY, "touch is not supported");
}

static void seat_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_seat_interface seat_implementation = {
    .get_pointer = seat_get_pointer,
    .get_keyboard = seat_get_keyboard,
    .get_touch = seat_get_touch,
    .release = seat_release,
};

static void bind_seat(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &dxwl_iface_seat, (int)version, id);

    UNUSED(data);
    if (resource == NULL)
        return;
    wl_resource_set_implementation(resource, &seat_implementation, NULL, NULL);
    wl_seat_send_capabilities(resource, DXWL_SEAT_CAPS);
    if (version >= WL_SEAT_NAME_SINCE_VERSION)
        wl_seat_send_name(resource, "seat0");
    emit_event(DXWL_EV_SEAT, host.seat.id, DXWL_SEAT_CAPS);
}

/* --- wl_subcompositor / wl_subsurface ------------------------------------- */

static const struct wl_subsurface_interface subsurface_implementation;

static void subsurface_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->subsurface == resource)
        surface->subsurface = NULL;
}

static void subsurface_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void subsurface_set_position(struct wl_client *client, struct wl_resource *resource, int32_t x,
                                    int32_t y)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface == NULL)
        return;
    surface->sub_x = x;
    surface->sub_y = y;
    emit_event4(DXWL_EV_SUBSURFACE_PLACE, surface->id, 0, x, y);
}

static void subsurface_place(struct wl_client *client, struct wl_resource *resource,
                             struct wl_resource *sibling)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(sibling);
}

static void subsurface_sync(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    UNUSED(resource);
}

static void subsurface_desync(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    UNUSED(resource);
}

static const struct wl_subsurface_interface subsurface_implementation = {
    .destroy = subsurface_destroy,
    .set_position = subsurface_set_position,
    .place_above = subsurface_place,
    .place_below = subsurface_place,
    .set_sync = subsurface_sync,
    .set_desync = subsurface_desync,
};

static void subcompositor_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void subcompositor_get_subsurface(struct wl_client *client, struct wl_resource *resource,
                                         uint32_t id, struct wl_resource *surface_resource,
                                         struct wl_resource *parent_resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(surface_resource);
    struct dxwl_surface *parent = wl_resource_get_user_data(parent_resource);
    struct wl_resource *subsurface;

    if (surface == NULL || parent == NULL || surface == parent || surface->xdg_surface != NULL ||
        surface->subsurface != NULL || surface->parent >= 0) {
        post_error(resource, WL_SUBCOMPOSITOR_ERROR_BAD_SURFACE, "surface cannot become a subsurface");
        return;
    }
    subsurface = wl_resource_create(client, &dxwl_iface_subsurface, wl_resource_get_version(resource), id);
    if (subsurface == NULL)
        return;
    surface->parent = parent->id;
    surface->subsurface = subsurface;
    wl_resource_set_implementation(subsurface, &subsurface_implementation, surface, subsurface_destroyed);
    emit_event(DXWL_EV_SUBSURFACE, surface->id, parent->id);
}

static const struct wl_subcompositor_interface subcompositor_implementation = {
    .destroy = subcompositor_destroy,
    .get_subsurface = subcompositor_get_subsurface,
};

static void bind_subcompositor(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &dxwl_iface_subcompositor, (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &subcompositor_implementation, NULL, NULL);
}

/* --- xdg_shell ------------------------------------------------------------ */

static const struct xdg_toplevel_interface toplevel_implementation;
static const struct xdg_popup_interface popup_implementation;
static const struct xdg_positioner_interface positioner_implementation;
static void popup_destroyed(struct wl_resource *resource);
static void positioner_destroyed(struct wl_resource *resource);

static void close_xdg_surface(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->xdg_surface == resource)
        surface->xdg_surface = NULL;
}

static void xdg_surface_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void close_toplevel(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->toplevel == resource)
        surface->toplevel = NULL;
}

static void xdg_surface_get_toplevel(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct wl_resource *toplevel;

    if (surface == NULL)
        return;
    toplevel = wl_resource_create(client, &xdg_toplevel_interface,
                                  wl_resource_get_version(resource), id);
    if (toplevel == NULL)
        return;
    surface->toplevel = toplevel;
    wl_resource_set_implementation(toplevel, &toplevel_implementation, surface, close_toplevel);
    emit_text(DXWL_EV_TOPLEVEL, surface->id, "");
}

static void send_popup_configure(struct dxwl_surface *surface)
{
    uint32_t serial;

    if (surface->popup == NULL || surface->xdg_surface == NULL)
        return;
    xdg_popup_send_configure(surface->popup, surface->popup_x, surface->popup_y,
                             (int32_t)surface->popup_width, (int32_t)surface->popup_height);
    serial = wl_display_next_serial(host.display);
    xdg_surface_send_configure(surface->xdg_surface, serial);
}

static void place_popup(struct dxwl_surface *surface, struct dxwl_positioner *positioner)
{
    if (positioner == NULL)
        return;
    surface->popup_x = positioner->anchor_x + positioner->offset_x;
    surface->popup_y = positioner->anchor_y + positioner->offset_y;
    surface->popup_width = (uint32_t)positioner->width;
    surface->popup_height = (uint32_t)positioner->height;
}

static void xdg_surface_get_popup(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                  struct wl_resource *parent, struct wl_resource *positioner)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_surface *parent_surface = parent == NULL ? NULL : wl_resource_get_user_data(parent);
    struct dxwl_positioner *positioner_data = positioner == NULL ? NULL : wl_resource_get_user_data(positioner);
    struct wl_resource *popup;

    if (surface == NULL)
        return;
    if (surface->popup != NULL) {
        post_error(resource, XDG_SURFACE_ERROR_ALREADY_CONSTRUCTED, "popup already constructed");
        return;
    }
    popup = wl_resource_create(client, &xdg_popup_interface, wl_resource_get_version(resource), id);
    if (popup == NULL)
        return;
    surface->popup = popup;
    surface->popup_parent = parent_surface == NULL ? -1 : parent_surface->id;
    surface->popup_done = 0;
    place_popup(surface, positioner_data);
    wl_resource_set_implementation(popup, &popup_implementation, surface, popup_destroyed);
    send_popup_configure(surface);
    emit_event4(DXWL_EV_POPUP, surface->id, surface->popup_parent, surface->popup_x, surface->popup_y);
}

static void ignore_surface_rect(struct wl_client *client, struct wl_resource *resource,
                                int32_t x, int32_t y, int32_t width, int32_t height)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(x);
    UNUSED(y);
    UNUSED(width);
    UNUSED(height);
}

static void xdg_surface_ack_configure(struct wl_client *client, struct wl_resource *resource,
                                      uint32_t serial)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(serial);
}

static const struct xdg_surface_interface xdg_surface_implementation = {
    .destroy = xdg_surface_destroy,
    .get_toplevel = xdg_surface_get_toplevel,
    .get_popup = xdg_surface_get_popup,
    .set_window_geometry = ignore_surface_rect,
    .ack_configure = xdg_surface_ack_configure,
};

static void xdg_wm_base_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void xdg_wm_base_create_positioner(struct wl_client *client, struct wl_resource *resource,
                                          uint32_t id)
{
    struct dxwl_positioner *positioner = calloc(1, sizeof(*positioner));
    struct wl_resource *positioner_resource;

    if (positioner == NULL)
        return;
    positioner_resource = wl_resource_create(client, &xdg_positioner_interface,
                                             wl_resource_get_version(resource), id);
    if (positioner_resource == NULL) {
        free(positioner);
        return;
    }
    wl_resource_set_implementation(positioner_resource, &positioner_implementation, positioner,
                                   positioner_destroyed);
}

static void xdg_wm_base_get_xdg_surface(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t id, struct wl_resource *surface_resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(surface_resource);
    struct wl_resource *xdg_surface;

    if (surface == NULL)
        return;
    if (surface->xdg_surface != NULL) {
        post_error(resource, XDG_WM_BASE_ERROR_ROLE, "surface already has a role");
        return;
    }
    xdg_surface = wl_resource_create(client, &xdg_surface_interface,
                                     wl_resource_get_version(resource), id);
    if (xdg_surface == NULL)
        return;
    surface->xdg_surface = xdg_surface;
    wl_resource_set_implementation(xdg_surface, &xdg_surface_implementation, surface,
                                   close_xdg_surface);
}

static void xdg_wm_base_pong(struct wl_client *client, struct wl_resource *resource, uint32_t serial)
{
    UNUSED(client);
    UNUSED(resource);
    emit_event(DXWL_EV_PING, 0, (int32_t)serial);
}

static const struct xdg_wm_base_interface wm_base_implementation = {
    .destroy = xdg_wm_base_destroy,
    .create_positioner = xdg_wm_base_create_positioner,
    .get_xdg_surface = xdg_wm_base_get_xdg_surface,
    .pong = xdg_wm_base_pong,
};

static void bind_wm_base(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &xdg_wm_base_interface,
                                                      (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &wm_base_implementation, NULL, NULL);
}

static void toplevel_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void toplevel_set_parent(struct wl_client *client, struct wl_resource *resource,
                                struct wl_resource *parent)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(parent);
}

static void toplevel_set_title(struct wl_client *client, struct wl_resource *resource, const char *title)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface != NULL)
        emit_text(DXWL_EV_TITLE, surface->id, title);
}

static void toplevel_set_app_id(struct wl_client *client, struct wl_resource *resource, const char *app_id)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface != NULL)
        emit_text(DXWL_EV_TOPLEVEL, surface->id, app_id);
}

static void ignore_seat_serial_xy(struct wl_client *client, struct wl_resource *resource,
                                  struct wl_resource *seat, uint32_t serial, int32_t x, int32_t y)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(seat);
    UNUSED(serial);
    UNUSED(x);
    UNUSED(y);
}

static void ignore_seat_serial(struct wl_client *client, struct wl_resource *resource,
                               struct wl_resource *seat, uint32_t serial)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(seat);
    UNUSED(serial);
}

static void ignore_resize(struct wl_client *client, struct wl_resource *resource,
                          struct wl_resource *seat, uint32_t serial, uint32_t edges)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(seat);
    UNUSED(serial);
    UNUSED(edges);
}

static void ignore_two_ints(struct wl_client *client, struct wl_resource *resource,
                            int32_t a, int32_t b)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(a);
    UNUSED(b);
}

static void ignore_toplevel_state(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    UNUSED(resource);
}

static void ignore_fullscreen(struct wl_client *client, struct wl_resource *resource,
                              struct wl_resource *output)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(output);
}

static const struct xdg_toplevel_interface toplevel_implementation = {
    .destroy = toplevel_destroy,
    .set_parent = toplevel_set_parent,
    .set_title = toplevel_set_title,
    .set_app_id = toplevel_set_app_id,
    .show_window_menu = ignore_seat_serial_xy,
    .move = ignore_seat_serial,
    .resize = ignore_resize,
    .set_max_size = ignore_two_ints,
    .set_min_size = ignore_two_ints,
    .set_maximized = ignore_toplevel_state,
    .unset_maximized = ignore_toplevel_state,
    .set_fullscreen = ignore_fullscreen,
    .unset_fullscreen = ignore_toplevel_state,
    .set_minimized = ignore_toplevel_state,
};

static void popup_closed(struct dxwl_surface *surface)
{
    if (surface == NULL || surface->popup == NULL)
        return;
    surface->popup = NULL;
    if (surface->popup_done)
        return;
    surface->popup_done = 1;
    emit_event(DXWL_EV_POPUP_DONE, surface->id, 0);
}

static void popup_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->popup == resource)
        popup_closed(surface);
}

static void popup_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void popup_grab(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat,
                       uint32_t serial)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(seat);
    UNUSED(serial);
}

static void popup_reposition(struct wl_client *client, struct wl_resource *resource,
                             struct wl_resource *positioner, uint32_t token)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_positioner *positioner_data = wl_resource_get_user_data(positioner);

    UNUSED(client);
    if (surface == NULL)
        return;
    place_popup(surface, positioner_data);
    emit_event4(DXWL_EV_POPUP, surface->id, surface->popup_parent, surface->popup_x, surface->popup_y);
    send_popup_configure(surface);
    if (wl_resource_get_version(resource) >= XDG_POPUP_REPOSITIONED_SINCE_VERSION)
        xdg_popup_send_repositioned(resource, token);
}

static const struct xdg_popup_interface popup_implementation = {
    .destroy = popup_destroy,
    .grab = popup_grab,
    .reposition = popup_reposition,
};

static void positioner_destroyed(struct wl_resource *resource)
{
    free(wl_resource_get_user_data(resource));
}

static void positioner_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void positioner_set_size(struct wl_client *client, struct wl_resource *resource, int32_t width,
                                int32_t height)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner == NULL)
        return;
    positioner->width = width;
    positioner->height = height;
}

static void positioner_set_anchor_rect(struct wl_client *client, struct wl_resource *resource, int32_t x,
                                       int32_t y, int32_t width, int32_t height)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    UNUSED(width);
    UNUSED(height);
    if (positioner == NULL)
        return;
    positioner->anchor_x = x;
    positioner->anchor_y = y;
}

static void positioner_set_offset(struct wl_client *client, struct wl_resource *resource, int32_t x,
                                  int32_t y)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner == NULL)
        return;
    positioner->offset_x = x;
    positioner->offset_y = y;
}

static const struct xdg_positioner_interface positioner_implementation = {
    .destroy = positioner_destroy,
    .set_size = positioner_set_size,
    .set_anchor_rect = positioner_set_anchor_rect,
    .set_anchor = ignore_one_uint,
    .set_gravity = ignore_one_uint,
    .set_constraint_adjustment = ignore_one_uint,
    .set_offset = positioner_set_offset,
};

/* --- wp_viewporter -------------------------------------------------------- */

static void viewport_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->viewport == resource)
        surface->viewport = NULL;
}

static void viewport_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void viewport_set_source(struct wl_client *client, struct wl_resource *resource, int32_t x,
                                int32_t y, int32_t width, int32_t height)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(x);
    UNUSED(y);
    UNUSED(width);
    UNUSED(height);
}

static void viewport_set_destination(struct wl_client *client, struct wl_resource *resource, int32_t width,
                                     int32_t height)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(width);
    UNUSED(height);
}

static const struct wp_viewport_interface viewport_implementation = {
    .destroy = viewport_destroy,
    .set_source = viewport_set_source,
    .set_destination = viewport_set_destination,
};

static void viewporter_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void viewporter_get_viewport(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                    struct wl_resource *surface_resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(surface_resource);
    struct wl_resource *viewport;

    if (surface == NULL)
        return;
    if (surface->viewport != NULL) {
        post_error(resource, WP_VIEWPORTER_ERROR_VIEWPORT_EXISTS, "surface already has a viewport");
        return;
    }
    viewport = wl_resource_create(client, &wp_viewport_interface, wl_resource_get_version(resource), id);
    if (viewport == NULL)
        return;
    surface->viewport = viewport;
    wl_resource_set_implementation(viewport, &viewport_implementation, surface, viewport_destroyed);
}

static const struct wp_viewporter_interface viewporter_implementation = {
    .destroy = viewporter_destroy,
    .get_viewport = viewporter_get_viewport,
};

static void bind_viewporter(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &wp_viewporter_interface, (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &viewporter_implementation, NULL, NULL);
}

/* --- wp_fractional_scale_v1 ----------------------------------------------- */

static void fractional_scale_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->fractional_scale == resource)
        surface->fractional_scale = NULL;
}

static void fractional_scale_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wp_fractional_scale_v1_interface fractional_scale_implementation = {
    .destroy = fractional_scale_destroy,
};

static void fractional_scale_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void fractional_scale_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                 struct wl_resource *surface_resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(surface_resource);
    struct wl_resource *fractional_scale;

    if (surface == NULL)
        return;
    if (surface->fractional_scale != NULL) {
        post_error(resource, WP_FRACTIONAL_SCALE_MANAGER_V1_ERROR_FRACTIONAL_SCALE_EXISTS,
                   "surface already has a fractional scale object");
        return;
    }
    fractional_scale = wl_resource_create(client, &wp_fractional_scale_v1_interface,
                                          wl_resource_get_version(resource), id);
    if (fractional_scale == NULL)
        return;
    surface->fractional_scale = fractional_scale;
    wl_resource_set_implementation(fractional_scale, &fractional_scale_implementation, surface,
                                   fractional_scale_destroyed);
    wp_fractional_scale_v1_send_preferred_scale(fractional_scale, (uint32_t)surface->scale);
}

static const struct wp_fractional_scale_manager_v1_interface fractional_scale_manager_implementation = {
    .destroy = fractional_scale_manager_destroy,
    .get_fractional_scale = fractional_scale_get,
};

static void bind_fractional_scale(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &wp_fractional_scale_manager_v1_interface,
                                                      (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &fractional_scale_manager_implementation, NULL, NULL);
}

/* --- zxdg_decoration_manager_v1 ------------------------------------------- */

static uint32_t decoration_protocol_mode(int32_t mode)
{
    if (mode == DXWL_DECORATION_SERVER)
        return ZXDG_TOPLEVEL_DECORATION_V1_MODE_SERVER_SIDE;
    return ZXDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE;
}

static void send_decoration_configure(struct dxwl_surface *surface)
{
    uint32_t serial;

    if (surface->decoration == NULL)
        return;
    zxdg_toplevel_decoration_v1_send_configure(surface->decoration,
                                               decoration_protocol_mode(surface->decoration_mode));
    if (surface->xdg_surface == NULL)
        return;
    serial = wl_display_next_serial(host.display);
    xdg_surface_send_configure(surface->xdg_surface, serial);
}

static void decoration_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->decoration == resource)
        surface->decoration = NULL;
}

static void decoration_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void decoration_set_mode(struct wl_client *client, struct wl_resource *resource, uint32_t mode)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface == NULL)
        return;
    if (mode != ZXDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE &&
        mode != ZXDG_TOPLEVEL_DECORATION_V1_MODE_SERVER_SIDE) {
        post_error(resource, ZXDG_TOPLEVEL_DECORATION_V1_ERROR_INVALID_MODE, "invalid decoration mode");
        return;
    }
    send_decoration_configure(surface);
}

static void decoration_unset_mode(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface != NULL)
        send_decoration_configure(surface);
}

static const struct zxdg_toplevel_decoration_v1_interface decoration_implementation = {
    .destroy = decoration_destroy,
    .set_mode = decoration_set_mode,
    .unset_mode = decoration_unset_mode,
};

static void decoration_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void decoration_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                   struct wl_resource *toplevel)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(toplevel);
    struct wl_resource *decoration;

    if (surface == NULL)
        return;
    if (surface->decoration != NULL) {
        post_error(resource, ZXDG_TOPLEVEL_DECORATION_V1_ERROR_ALREADY_CONSTRUCTED,
                   "surface already has a decoration");
        return;
    }
    decoration = wl_resource_create(client, &zxdg_toplevel_decoration_v1_interface,
                                    wl_resource_get_version(resource), id);
    if (decoration == NULL)
        return;
    surface->decoration = decoration;
    wl_resource_set_implementation(decoration, &decoration_implementation, surface,
                                   decoration_destroyed);
    send_decoration_configure(surface);
}

static const struct zxdg_decoration_manager_v1_interface decoration_manager_implementation = {
    .destroy = decoration_manager_destroy,
    .get_toplevel_decoration = decoration_manager_get,
};

static void bind_decoration(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &zxdg_decoration_manager_v1_interface,
                                                      (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &decoration_manager_implementation, NULL, NULL);
}

/* --- wl_output ------------------------------------------------------------ */

static void send_output_info(struct wl_resource *resource)
{
    int version = wl_resource_get_version(resource);

    wl_output_send_geometry(resource, 0, 0, 0, 0, WL_OUTPUT_SUBPIXEL_UNKNOWN,
                            host.out_make, host.out_model, WL_OUTPUT_TRANSFORM_NORMAL);
    wl_output_send_mode(resource, WL_OUTPUT_MODE_CURRENT | WL_OUTPUT_MODE_PREFERRED,
                        host.out_width, host.out_height, DXWL_REFRESH_MHZ);
    if (version >= WL_OUTPUT_SCALE_SINCE_VERSION)
        wl_output_send_scale(resource, host.out_scale);
    if (version >= WL_OUTPUT_DONE_SINCE_VERSION)
        wl_output_send_done(resource);
}

static void output_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_output_interface output_implementation = {
    .release = output_release,
};

static void output_destroyed(struct wl_resource *resource)
{
    struct dxwl_output_resource **link = &host.outputs;

    while (*link != NULL && (*link)->resource != resource)
        link = &(*link)->next;
    if (*link != NULL) {
        struct dxwl_output_resource *dead = *link;

        *link = dead->next;
        free(dead);
    }
}

static void bind_output(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct dxwl_output_resource *entry = calloc(1, sizeof(*entry));

    UNUSED(data);
    if (entry == NULL)
        return;
    entry->resource = wl_resource_create(client, &dxwl_iface_output, (int)version, id);
    if (entry->resource == NULL) {
        free(entry);
        return;
    }
    wl_resource_set_implementation(entry->resource, &output_implementation, NULL, output_destroyed);
    entry->next = host.outputs;
    host.outputs = entry;
    send_output_info(entry->resource);
}

/* --- clients -------------------------------------------------------------- */

static void client_destroyed(struct wl_listener *listener, void *data)
{
    struct dxwl_client *entry = (struct dxwl_client *)((char *)listener -
                                                       offsetof(struct dxwl_client, destroy));
    struct dxwl_client **link = &host.clients;

    UNUSED(data);
    while (*link != NULL && *link != entry)
        link = &(*link)->next;
    if (*link != NULL)
        *link = entry->next;
    emit_event(DXWL_EV_CLIENT_DEL, entry->id, 0);
    free(entry);
}

static void client_created(struct wl_listener *listener, void *data)
{
    struct dxwl_client *entry = calloc(1, sizeof(*entry));

    UNUSED(listener);
    if (entry == NULL)
        return;
    entry->id = host.next_client++;
    entry->client = data;
    entry->destroy.notify = client_destroyed;
    wl_client_add_destroy_listener(entry->client, &entry->destroy);
    entry->next = host.clients;
    host.clients = entry;
    emit_event(DXWL_EV_CLIENT_ADD, entry->id, 0);
}

/* --- wp_presentation ------------------------------------------------------ */

struct dxwl_presentation_interface {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*feedback)(struct wl_client *client, struct wl_resource *resource,
                     struct wl_resource *surface, uint32_t id);
};

static void presentation_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void presentation_feedback(struct wl_client *client, struct wl_resource *resource,
                                  struct wl_resource *surface_resource, uint32_t id)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(surface_resource);
    struct dxwl_presentation_feedback *feedback = calloc(1, sizeof(*feedback));

    if (feedback == NULL)
        return;
    feedback->id = host.next_presentation++;
    feedback->surface = surface == NULL ? -1 : surface->id;
    feedback->resource = wl_resource_create(client, &dxwl_presentation_feedback_interface,
                                            wl_resource_get_version(resource), id);
    if (feedback->resource == NULL) {
        free(feedback);
        return;
    }
    wl_resource_set_implementation(feedback->resource, NULL, feedback, feedback_destroyed);
    feedback->next = host.feedbacks;
    host.feedbacks = feedback;
    if (surface != NULL)
        emit_event(DXWL_EV_PRESENTATION, surface->id, feedback->id);
}

static const struct dxwl_presentation_interface presentation_implementation = {
    .destroy = presentation_destroy,
    .feedback = presentation_feedback,
};

static void bind_presentation(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &wp_presentation_interface,
                                                      (int)version, id);

    UNUSED(data);
    if (resource == NULL)
        return;
    wl_resource_set_implementation(resource, &presentation_implementation, NULL, NULL);
    dxwl_dyn_post_event(resource, 0, (unsigned int)CLOCK_MONOTONIC);
}

/* --- lifecycle ------------------------------------------------------------ */

static void host_reset(void)
{
    dxwl_event_cb cb = host.sink.cb;
    void *user = host.sink.user;

    if (host.display != NULL)
        wl_display_destroy(host.display);
    clear_data_state();
    free(host.seat.keymap);
    dxwl_dyn_unload();
    memset(&host, 0, sizeof(host));
    host.sink.cb = cb;
    host.sink.user = user;
}

static void add_globals(void)
{
    wl_global_create(host.display, &dxwl_iface_compositor, 4, NULL, bind_compositor);
    wl_global_create(host.display, &dxwl_iface_shm, 1, NULL, bind_shm);
    wl_global_create(host.display, &dxwl_iface_seat, 5, NULL, bind_seat);
    wl_global_create(host.display, &dxwl_iface_output, 3, NULL, bind_output);
    wl_global_create(host.display, &xdg_wm_base_interface, 1, NULL, bind_wm_base);
    wl_global_create(host.display, &dxwl_iface_subcompositor, 1, NULL, bind_subcompositor);
    wl_global_create(host.display, &wp_viewporter_interface, 1, NULL, bind_viewporter);
    wl_global_create(host.display, &wp_fractional_scale_manager_v1_interface, 1, NULL,
                     bind_fractional_scale);
    wl_global_create(host.display, &zxdg_decoration_manager_v1_interface, 1, NULL, bind_decoration);
    wl_global_create(host.display, &zwp_linux_dmabuf_v1_interface, 3, NULL, bind_dmabuf);
    wl_global_create(host.display, &dxwl_iface_data_device_manager, 3, NULL,
                     bind_data_device_manager);
    wl_global_create(host.display, &wp_presentation_interface, 2, NULL, bind_presentation);
}

int dxwl_start(const char *name)
{
    const char *runtime;

    if (host.display != NULL)
        return DXWL_OK;
    if (name == NULL || name[0] == '\0')
        return DXWL_ERR;
    if (dxwl_dyn_load() != 0)
        return DXWL_NO_LIB;
    signal(SIGPIPE, SIG_IGN);
    host.display = wl_display_create();
    if (host.display == NULL)
        goto failed;
    host.loop = wl_display_get_event_loop(host.display);
    if (host.loop == NULL)
        goto failed;
    runtime = getenv("XDG_RUNTIME_DIR");
    if (runtime == NULL || runtime[0] == '\0')
        goto failed;
    if (snprintf(host.socket_path, sizeof(host.socket_path), "%s/%s", runtime, name) >=
        (int)sizeof(host.socket_path))
        goto failed;
    if (wl_display_add_socket(host.display, name) != 0)
        goto failed;
    host.next_client = 1;
    host.next_surface = 1;
    host.next_buffer = 1;
    host.next_callback = 1;
    host.next_presentation = 1;
    host.next_source = 1;
    host.next_offer = 1;
    host.next_token = 1;
    host.seat.id = DXWL_SEAT_ID;
    host.out_width = 1920;
    host.out_height = 1080;
    host.out_scale = 1;
    snprintf(host.out_name, sizeof(host.out_name), "%s", "dominux");
    snprintf(host.out_make, sizeof(host.out_make), "%s", "dominux");
    snprintf(host.out_model, sizeof(host.out_model), "%s", "waylandX");
    host.client_created.notify = client_created;
    wl_display_add_client_created_listener(host.display, &host.client_created);
    add_globals();
    return DXWL_OK;

failed:
    host_reset();
    return DXWL_ERR;
}

int dxwl_subscribe(dxwl_event_cb cb, void *user)
{
    host.sink.cb = cb;
    host.sink.user = user;
    return DXWL_OK;
}

const char *dxwl_socket(void)
{
    return host.socket_path;
}

int dxwl_fd(void)
{
    if (host.loop == NULL)
        return -1;
    return wl_event_loop_get_fd(host.loop);
}

int dxwl_dispatch(int32_t timeout_ms)
{
    int result;

    if (host.loop == NULL || timeout_ms < 0)
        return DXWL_ERR;
    result = wl_event_loop_dispatch(host.loop, (int)timeout_ms);
    wl_display_flush_clients(host.display);
    return result < 0 ? DXWL_ERR : DXWL_OK;
}

int dxwl_flush(void)
{
    if (host.display == NULL)
        return DXWL_ERR;
    wl_display_flush_clients(host.display);
    return DXWL_OK;
}

void dxwl_stop(void)
{
    host_reset();
}

/* --- server -> client ----------------------------------------------------- */

static void push_state(struct wl_array *states, int32_t *slots, size_t *used, int32_t state)
{
    if (*used >= DXWL_STATES_MAX)
        return;
    slots[*used] = state;
    *used += 1;
    states->data = slots;
    states->size = *used * sizeof(*slots);
    states->alloc = DXWL_STATES_MAX * sizeof(*slots);
}

int dxwl_configure(int32_t surface_id, int32_t width, int32_t height, int32_t maximized,
                   int32_t fullscreen)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    int32_t slots[DXWL_STATES_MAX];
    struct wl_array states;
    size_t used = 0;
    uint32_t serial;

    if (surface == NULL || surface->xdg_surface == NULL || surface->toplevel == NULL)
        return DXWL_ERR;
    if (width <= 0 || height <= 0)
        return DXWL_ERR;
    memset(&states, 0, sizeof(states));
    if (maximized)
        push_state(&states, slots, &used, XDG_TOPLEVEL_STATE_MAXIMIZED);
    if (fullscreen)
        push_state(&states, slots, &used, XDG_TOPLEVEL_STATE_FULLSCREEN);
    xdg_toplevel_send_configure(surface->toplevel, width, height, &states);
    serial = wl_display_next_serial(host.display);
    xdg_surface_send_configure(surface->xdg_surface, serial);
    return DXWL_OK;
}

int dxwl_frame_done(int32_t surface_id, int32_t callback_id, uint32_t ms)
{
    struct dxwl_callback *callback = find_callback(callback_id);
    struct wl_resource *resource;

    if (callback == NULL || callback->surface != surface_id)
        return DXWL_ERR;
    resource = callback->resource;
    wl_callback_send_done(resource, ms);
    wl_resource_destroy(resource);
    return DXWL_OK;
}

int dxwl_presentation_done(int32_t feedback_id, uint32_t tv_sec_hi, uint32_t tv_sec_lo,
                           uint32_t tv_nsec, uint32_t refresh, uint32_t seq_hi, uint32_t seq_lo,
                           uint32_t flags)
{
    struct dxwl_presentation_feedback *feedback = find_feedback(feedback_id);
    struct wl_resource *resource;

    if (feedback == NULL)
        return DXWL_ERR;
    resource = feedback->resource;
    dxwl_dyn_post_event(resource, 1, tv_sec_hi, tv_sec_lo, tv_nsec, refresh, seq_hi, seq_lo, flags);
    wl_resource_destroy(resource);
    return DXWL_OK;
}

int dxwl_release_buffer(int32_t buffer_id)
{
    struct dxwl_buffer *buffer = find_buffer(buffer_id);

    if (buffer == NULL)
        return DXWL_ERR;
    wl_buffer_send_release(buffer->resource);
    return DXWL_OK;
}

int dxwl_close_surface(int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct wl_resource *toplevel;
    struct wl_resource *xdg_surface;
    struct wl_resource *resource;

    if (surface == NULL)
        return DXWL_ERR;
    toplevel = surface->toplevel;
    xdg_surface = surface->xdg_surface;
    resource = surface->resource;
    if (toplevel != NULL)
        xdg_toplevel_send_close(toplevel);
    surface->dead = 1;
    unlink_surface(surface);
    detach_children(surface);
    detach_popups(surface);
    drop_surface_roles(surface);
    emit_event(DXWL_EV_SURFACE_DEL, surface->id, 0);
    if (toplevel != NULL)
        wl_resource_destroy(toplevel);
    if (xdg_surface != NULL)
        wl_resource_destroy(xdg_surface);
    if (resource != NULL)
        wl_resource_destroy(resource);
    return DXWL_OK;
}

int dxwl_popup_done(int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);

    if (surface == NULL || surface->popup == NULL)
        return DXWL_ERR;
    xdg_popup_send_popup_done(surface->popup);
    popup_closed(surface);
    return DXWL_OK;
}

int dxwl_decoration(int32_t surface_id, int32_t mode)
{
    struct dxwl_surface *surface = find_surface(surface_id);

    if (surface == NULL || (mode != DXWL_DECORATION_SERVER && mode != DXWL_DECORATION_CLIENT))
        return DXWL_ERR;
    surface->decoration_mode = mode;
    send_decoration_configure(surface);
    return DXWL_OK;
}

int dxwl_surface_scale(int32_t surface_id, int32_t scale)
{
    struct dxwl_surface *surface = find_surface(surface_id);

    if (surface == NULL || scale <= 0)
        return DXWL_ERR;
    surface->scale = scale;
    if (surface->fractional_scale != NULL)
        wp_fractional_scale_v1_send_preferred_scale(surface->fractional_scale, (uint32_t)scale);
    return DXWL_OK;
}

int dxwl_output(int32_t width, int32_t height, int32_t scale, const char *name, const char *make,
                const char *model)
{
    struct dxwl_output_resource *entry;

    if (width <= 0 || height <= 0 || scale <= 0)
        return DXWL_ERR;
    host.out_width = width;
    host.out_height = height;
    host.out_scale = scale;
    if (name != NULL)
        snprintf(host.out_name, sizeof(host.out_name), "%s", name);
    if (make != NULL)
        snprintf(host.out_make, sizeof(host.out_make), "%s", make);
    if (model != NULL)
        snprintf(host.out_model, sizeof(host.out_model), "%s", model);
    for (entry = host.outputs; entry != NULL; entry = entry->next)
        send_output_info(entry->resource);
    return DXWL_OK;
}

/* --- input ---------------------------------------------------------------- */

int dxwl_set_keymap(const char *text, size_t len)
{
    struct dxwl_keyboard *keyboard;
    char *copy;

    if (text == NULL || len == 0)
        return DXWL_ERR;
    copy = malloc(len);
    if (copy == NULL)
        return DXWL_ERR;
    memcpy(copy, text, len);
    free(host.seat.keymap);
    host.seat.keymap = copy;
    host.seat.keymap_len = len;
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next)
        send_keymap(keyboard);
    return DXWL_OK;
}

int dxwl_keyboard_enter(int32_t seat_id, int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct wl_array keys;
    struct dxwl_keyboard *keyboard;
    uint32_t serial;

    if (seat_id != host.seat.id || surface == NULL)
        return DXWL_ERR;
    host.seat.keyboard_focus = surface->client;
    serial = wl_display_next_serial(host.display);
    memset(&keys, 0, sizeof(keys));
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next) {
        if (wl_resource_get_client(keyboard->resource) == surface->client)
            wl_keyboard_send_enter(keyboard->resource, serial, surface->resource, &keys);
    }
    return DXWL_OK;
}

int dxwl_keyboard_leave(int32_t seat_id, int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_keyboard *keyboard;
    uint32_t serial;

    if (seat_id != host.seat.id || surface == NULL)
        return DXWL_ERR;
    host.seat.keyboard_focus = NULL;
    serial = wl_display_next_serial(host.display);
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next) {
        if (wl_resource_get_client(keyboard->resource) == surface->client)
            wl_keyboard_send_leave(keyboard->resource, serial, surface->resource);
    }
    return DXWL_OK;
}

int dxwl_keyboard_key(int32_t seat_id, uint32_t time, uint32_t key, uint32_t pressed)
{
    struct dxwl_keyboard *keyboard;
    uint32_t serial;
    uint32_t state = pressed ? WL_KEYBOARD_KEY_STATE_PRESSED : WL_KEYBOARD_KEY_STATE_RELEASED;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next) {
        if (host.seat.keyboard_focus == NULL ||
            wl_resource_get_client(keyboard->resource) == host.seat.keyboard_focus)
            wl_keyboard_send_key(keyboard->resource, serial, time, key, state);
    }
    return DXWL_OK;
}

int dxwl_keyboard_modifiers(int32_t seat_id, uint32_t depressed, uint32_t latched, uint32_t locked,
                            uint32_t group)
{
    struct dxwl_keyboard *keyboard;
    uint32_t serial;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next)
        wl_keyboard_send_modifiers(keyboard->resource, serial, depressed, latched, locked, group);
    return DXWL_OK;
}

int dxwl_pointer_enter(int32_t seat_id, int32_t surface_id, int32_t x, int32_t y)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_pointer *pointer;
    uint32_t serial;

    if (seat_id != host.seat.id || surface == NULL)
        return DXWL_ERR;
    host.seat.pointer_focus = surface->client;
    serial = wl_display_next_serial(host.display);
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (wl_resource_get_client(pointer->resource) == surface->client)
            wl_pointer_send_enter(pointer->resource, serial, surface->resource,
                                  wl_fixed_from_int(x), wl_fixed_from_int(y));
    }
    return DXWL_OK;
}

int dxwl_pointer_leave(int32_t seat_id, int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_pointer *pointer;
    uint32_t serial;

    if (seat_id != host.seat.id || surface == NULL)
        return DXWL_ERR;
    host.seat.pointer_focus = NULL;
    serial = wl_display_next_serial(host.display);
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (wl_resource_get_client(pointer->resource) == surface->client)
            wl_pointer_send_leave(pointer->resource, serial, surface->resource);
    }
    return DXWL_OK;
}

int dxwl_pointer_motion(int32_t seat_id, uint32_t time, int32_t x, int32_t y)
{
    struct dxwl_pointer *pointer;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (host.seat.pointer_focus == NULL ||
            wl_resource_get_client(pointer->resource) == host.seat.pointer_focus)
            wl_pointer_send_motion(pointer->resource, time, wl_fixed_from_int(x), wl_fixed_from_int(y));
    }
    return DXWL_OK;
}

int dxwl_pointer_button(int32_t seat_id, uint32_t time, uint32_t button, uint32_t pressed)
{
    struct dxwl_pointer *pointer;
    uint32_t serial;
    uint32_t state = pressed ? WL_POINTER_BUTTON_STATE_PRESSED : WL_POINTER_BUTTON_STATE_RELEASED;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (host.seat.pointer_focus == NULL ||
            wl_resource_get_client(pointer->resource) == host.seat.pointer_focus)
            wl_pointer_send_button(pointer->resource, serial, time, button, state);
    }
    return DXWL_OK;
}

int dxwl_pointer_axis(int32_t seat_id, uint32_t time, uint32_t axis, int32_t value)
{
    struct dxwl_pointer *pointer;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next)
        wl_pointer_send_axis(pointer->resource, time, axis, wl_fixed_from_int(value));
    return DXWL_OK;
}

/* --- wl_data_device_manager / wl_data_source / wl_data_offer --------------- */

static const struct wl_data_source_interface source_implementation;
static const struct wl_data_offer_interface offer_implementation;
static const struct wl_data_device_interface device_implementation;
static const struct wl_data_device_manager_interface manager_implementation;

static void broadcast_selection(void);

static struct dxwl_data_source *find_source(int32_t id)
{
    struct dxwl_data_source *source;

    for (source = host.sources; source != NULL; source = source->next)
        if (source->id == id)
            return source;
    return NULL;
}

static struct dxwl_data_offer *find_offer(int32_t id)
{
    struct dxwl_data_offer *offer;

    for (offer = host.offers; offer != NULL; offer = offer->next)
        if (offer->id == id)
            return offer;
    return NULL;
}

static struct dxwl_data_token *find_token(int32_t token)
{
    struct dxwl_data_token *entry;

    for (entry = host.tokens; entry != NULL; entry = entry->next)
        if (entry->token == token)
            return entry;
    return NULL;
}

static void unlink_source(struct dxwl_data_source *source)
{
    struct dxwl_data_source **link = &host.sources;

    while (*link != NULL && *link != source)
        link = &(*link)->next;
    if (*link != NULL)
        *link = source->next;
    source->next = NULL;
}

static void unlink_offer(struct dxwl_data_offer *offer)
{
    struct dxwl_data_offer **link = &host.offers;

    while (*link != NULL && *link != offer)
        link = &(*link)->next;
    if (*link != NULL)
        *link = offer->next;
    offer->next = NULL;
}

static void unlink_device(struct dxwl_data_device *device)
{
    struct dxwl_data_device **link = &host.devices;

    while (*link != NULL && *link != device)
        link = &(*link)->next;
    if (*link != NULL)
        *link = device->next;
    device->next = NULL;
}

static void unlink_token(struct dxwl_data_token *entry)
{
    struct dxwl_data_token **link = &host.tokens;

    while (*link != NULL && *link != entry)
        link = &(*link)->next;
    if (*link != NULL)
        *link = entry->next;
    entry->next = NULL;
}

static void free_offer(struct dxwl_data_offer *offer)
{
    unlink_offer(offer);
    free(offer);
}

static int source_add_mime(struct dxwl_data_source *source, const char *mime)
{
    int index;

    if (mime == NULL || mime[0] == '\0')
        return DXWL_ERR;
    for (index = 0; index < source->mime_count; index++)
        if (strcmp(source->mimes[index], mime) == 0)
            return DXWL_OK;
    if (source->mime_count >= DXWL_MIME_COUNT)
        return DXWL_ERR;
    snprintf(source->mimes[source->mime_count], DXWL_MIME_LEN, "%s", mime);
    source->mime_count++;
    return DXWL_OK;
}

static void source_add_mimes(struct dxwl_data_source *source, const char *text)
{
    const char *start = text;

    if (text == NULL)
        return;
    for (;;) {
        const char *end = strchr(start, '\n');
        size_t length = end == NULL ? strlen(start) : (size_t)(end - start);
        char mime[DXWL_MIME_LEN];

        if (length >= DXWL_MIME_LEN)
            length = DXWL_MIME_LEN - 1;
        if (length > 0) {
            memcpy(mime, start, length);
            mime[length] = '\0';
            source_add_mime(source, mime);
        }
        if (end == NULL)
            break;
        start = end + 1;
    }
}

static void source_join_mimes(struct dxwl_data_source *source, char *out, size_t size)
{
    size_t used = 0;
    int index;

    for (index = 0; index < source->mime_count; index++) {
        size_t length = strlen(source->mimes[index]);
        size_t extra = (index == 0 ? 0 : 1) + length;

        if (used + extra + 1 > size)
            break;
        if (index > 0)
            out[used++] = '\n';
        memcpy(out + used, source->mimes[index], length);
        used += length;
    }
    out[used] = '\0';
}

static struct dxwl_data_offer *offer_new(struct wl_client *client, struct wl_resource *device,
                                         int32_t source_id)
{
    struct dxwl_data_offer *offer = calloc(1, sizeof(*offer));

    if (offer == NULL)
        return NULL;
    offer->id = host.next_offer++;
    offer->source = source_id;
    offer->client = client;
    offer->device = device;
    offer->next = host.offers;
    host.offers = offer;
    return offer;
}

static struct dxwl_data_token *token_new(int fd)
{
    struct dxwl_data_token *entry = calloc(1, sizeof(*entry));

    if (entry == NULL)
        return NULL;
    entry->token = host.next_token++;
    entry->fd = fd;
    entry->next = host.tokens;
    host.tokens = entry;
    return entry;
}

static void offer_destroyed(struct wl_resource *resource)
{
    struct dxwl_data_offer *offer = wl_resource_get_user_data(resource);

    if (offer == NULL)
        return;
    unlink_offer(offer);
    free(offer);
}

static void source_destroyed(struct wl_resource *resource)
{
    struct dxwl_data_source *source = wl_resource_get_user_data(resource);

    if (source == NULL)
        return;
    unlink_source(source);
    if (host.selection_offer != 0) {
        struct dxwl_data_offer *offer = find_offer(host.selection_offer);

        if (offer != NULL && offer->source == source->id) {
            free_offer(offer);
            host.selection_offer = 0;
        }
    }
    if (host.current_source == source->id) {
        host.current_source = 0;
        broadcast_selection();
        emit_event(DXWL_EV_SELECTION, 0, host.seat.id);
    }
    emit_event(DXWL_EV_DATA_CANCELLED, source->id, 0);
    free(source);
}

static void source_offer(struct wl_client *client, struct wl_resource *resource, const char *mime)
{
    struct dxwl_data_source *source = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (source != NULL)
        source_add_mime(source, mime);
}

static void source_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void source_set_actions(struct wl_client *client, struct wl_resource *resource,
                               uint32_t dnd_actions)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(dnd_actions);
}

static const struct wl_data_source_interface source_implementation = {
    .offer = source_offer,
    .destroy = source_destroy,
    .set_actions = source_set_actions,
};

static void offer_accept(struct wl_client *client, struct wl_resource *resource, uint32_t serial,
                         const char *mime_type)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(serial);
    UNUSED(mime_type);
}

static void offer_receive(struct wl_client *client, struct wl_resource *resource,
                          const char *mime_type, int32_t fd)
{
    struct dxwl_data_offer *offer = wl_resource_get_user_data(resource);
    struct dxwl_data_source *source;
    struct dxwl_data_token *token;

    UNUSED(client);
    if (offer == NULL) {
        close(fd);
        return;
    }
    source = find_source(offer->source);
    if (source == NULL || mime_type == NULL) {
        close(fd);
        return;
    }
    if (source->host) {
        token = token_new(fd);
        if (token == NULL) {
            close(fd);
            return;
        }
        emit_mime_event(DXWL_EV_DATA_SEND, source->id, token->token, mime_type);
        return;
    }
    if (source->resource == NULL) {
        close(fd);
        return;
    }
    wl_data_source_send_send(source->resource, mime_type, fd);
    close(fd);
}

static void offer_destroy_request(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void offer_finish(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    UNUSED(resource);
}

static void offer_set_actions(struct wl_client *client, struct wl_resource *resource,
                              uint32_t dnd_actions, uint32_t preferred_action)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(dnd_actions);
    UNUSED(preferred_action);
}

static const struct wl_data_offer_interface offer_implementation = {
    .accept = offer_accept,
    .receive = offer_receive,
    .destroy = offer_destroy_request,
    .finish = offer_finish,
    .set_actions = offer_set_actions,
};

static void send_selection_to_device(struct dxwl_data_device *device)
{
    struct dxwl_data_source *source = find_source(host.current_source);
    struct dxwl_data_offer *offer;
    int index;

    if (source == NULL) {
        wl_data_device_send_selection(device->resource, NULL);
        return;
    }
    offer = offer_new(device->client, device->resource, source->id);
    if (offer == NULL)
        return;
    offer->resource = wl_resource_create(device->client, &dxwl_iface_data_offer,
                                         wl_resource_get_version(device->resource), 0);
    if (offer->resource == NULL) {
        free_offer(offer);
        return;
    }
    wl_resource_set_implementation(offer->resource, &offer_implementation, offer, offer_destroyed);
    wl_data_device_send_data_offer(device->resource, offer->resource);
    for (index = 0; index < source->mime_count; index++)
        wl_data_offer_send_offer(offer->resource, source->mimes[index]);
    wl_data_device_send_selection(device->resource, offer->resource);
}

static void broadcast_selection(void)
{
    struct dxwl_data_device *device;

    for (device = host.devices; device != NULL; device = device->next)
        send_selection_to_device(device);
}

static void device_destroyed(struct wl_resource *resource)
{
    struct dxwl_data_device *device = wl_resource_get_user_data(resource);
    struct dxwl_data_offer *offer;

    if (device == NULL)
        return;
    unlink_device(device);
    offer = host.offers;
    while (offer != NULL) {
        struct dxwl_data_offer *next = offer->next;

        if (offer->device == resource && offer->resource != NULL)
            wl_resource_destroy(offer->resource);
        offer = next;
    }
    free(device);
}

static void device_start_drag(struct wl_client *client, struct wl_resource *resource,
                              struct wl_resource *source, struct wl_resource *origin,
                              struct wl_resource *icon, uint32_t serial)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(source);
    UNUSED(origin);
    UNUSED(icon);
    UNUSED(serial);
}

static void device_set_selection(struct wl_client *client, struct wl_resource *resource,
                                 struct wl_resource *source_resource, uint32_t serial)
{
    struct dxwl_data_source *source = source_resource == NULL ? NULL :
                                     wl_resource_get_user_data(source_resource);
    struct dxwl_data_offer *offer;
    char text[DXWL_TEXT];

    UNUSED(client);
    UNUSED(resource);
    UNUSED(serial);
    if (source != NULL && source->host)
        return;
    if (host.selection_offer != 0) {
        offer = find_offer(host.selection_offer);
        if (offer != NULL)
            free_offer(offer);
        host.selection_offer = 0;
    }
    host.current_source = source == NULL ? 0 : source->id;
    broadcast_selection();
    if (source == NULL) {
        emit_event(DXWL_EV_SELECTION, 0, host.seat.id);
        return;
    }
    offer = offer_new(source->client, NULL, source->id);
    if (offer == NULL)
        return;
    host.selection_offer = offer->id;
    source_join_mimes(source, text, sizeof(text));
    emit_mime_event(DXWL_EV_DATA_OFFER, offer->id, host.seat.id, text);
    emit_event(DXWL_EV_DATA_OFFER_DONE, offer->id, 0);
    emit_event(DXWL_EV_SELECTION, offer->id, host.seat.id);
}

static void device_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_data_device_interface device_implementation = {
    .start_drag = device_start_drag,
    .set_selection = device_set_selection,
    .release = device_release,
};

static void manager_create_data_source(struct wl_client *client, struct wl_resource *resource,
                                       uint32_t id)
{
    struct dxwl_data_source *source = calloc(1, sizeof(*source));

    if (source == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    source->resource = wl_resource_create(client, &dxwl_iface_data_source,
                                          wl_resource_get_version(resource), id);
    if (source->resource == NULL) {
        free(source);
        wl_resource_post_no_memory(resource);
        return;
    }
    source->id = host.next_source++;
    source->seat = host.seat.id;
    source->host = 0;
    source->client = client;
    wl_resource_set_implementation(source->resource, &source_implementation, source,
                                   source_destroyed);
    source->next = host.sources;
    host.sources = source;
}

static void manager_get_data_device(struct wl_client *client, struct wl_resource *resource,
                                    uint32_t id, struct wl_resource *seat_resource)
{
    struct dxwl_data_device *device = calloc(1, sizeof(*device));

    UNUSED(seat_resource);
    if (device == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    device->resource = wl_resource_create(client, &dxwl_iface_data_device,
                                          wl_resource_get_version(resource), id);
    if (device->resource == NULL) {
        free(device);
        wl_resource_post_no_memory(resource);
        return;
    }
    device->client = client;
    wl_resource_set_implementation(device->resource, &device_implementation, device,
                                   device_destroyed);
    device->next = host.devices;
    host.devices = device;
    send_selection_to_device(device);
}

static void manager_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_data_device_manager_interface manager_implementation = {
    .create_data_source = manager_create_data_source,
    .get_data_device = manager_get_data_device,
    .release = manager_release,
};

static void bind_data_device_manager(struct wl_client *client, void *data, uint32_t version,
                                     uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &dxwl_iface_data_device_manager,
                                                      (int)version, id);

    UNUSED(data);
    if (resource == NULL)
        return;
    wl_resource_set_implementation(resource, &manager_implementation, NULL, NULL);
}

static void drop_offers_of(int32_t source_id)
{
    struct dxwl_data_offer *offer = host.offers;

    while (offer != NULL) {
        struct dxwl_data_offer *next = offer->next;

        if (offer->source == source_id) {
            if (offer->resource == NULL) {
                unlink_offer(offer);
                free(offer);
            } else {
                /* The client still owns its wl_data_offer object; retiring the
                 * source must not free a resource id the client has not
                 * destroyed itself. */
                offer->source = 0;
            }
        }
        offer = next;
    }
}

static void clear_data_state(void)
{
    while (host.tokens != NULL) {
        struct dxwl_data_token *entry = host.tokens;

        unlink_token(entry);
        close(entry->fd);
        free(entry);
    }
    while (host.sources != NULL) {
        struct dxwl_data_source *source = host.sources;

        unlink_source(source);
        free(source);
    }
    while (host.offers != NULL) {
        struct dxwl_data_offer *offer = host.offers;

        unlink_offer(offer);
        free(offer);
    }
    host.current_source = 0;
    host.selection_offer = 0;
}

int dxwl_data_read(int32_t offer_id, const char *mime)
{
    struct dxwl_data_offer *offer = find_offer(offer_id);
    struct dxwl_data_source *source;
    int fds[2];

    if (offer == NULL || mime == NULL)
        return DXWL_ERR;
    source = find_source(offer->source);
    if (source == NULL || source->host || source->resource == NULL)
        return DXWL_ERR;
    if (pipe2(fds, O_CLOEXEC) != 0)
        return DXWL_ERR;
    wl_data_source_send_send(source->resource, mime, fds[1]);
    close(fds[1]);
    return fds[0];
}

int dxwl_data_source(int32_t seat_id, const char *mimes)
{
    struct dxwl_data_source *source;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    source = calloc(1, sizeof(*source));
    if (source == NULL)
        return DXWL_ERR;
    source->id = host.next_source++;
    source->seat = seat_id;
    source->host = 1;
    source_add_mimes(source, mimes);
    source->next = host.sources;
    host.sources = source;
    host.current_source = source->id;
    broadcast_selection();
    return source->id;
}

int dxwl_data_supply(int32_t token, const char *data, int32_t len)
{
    struct dxwl_data_token *entry = find_token(token);
    const char *cursor = data;
    int32_t left = len;
    int result = DXWL_OK;

    if (entry == NULL)
        return DXWL_ERR;
    unlink_token(entry);
    if (left < 0 || (cursor == NULL && left > 0)) {
        close(entry->fd);
        free(entry);
        return DXWL_ERR;
    }
    while (left > 0) {
        ssize_t written = write(entry->fd, cursor, (size_t)left);

        if (written < 0) {
            if (errno == EINTR)
                continue;
            result = DXWL_ERR;
            break;
        }
        cursor += written;
        left -= (int32_t)written;
    }
    close(entry->fd);
    free(entry);
    return result;
}

int dxwl_data_source_destroy(int32_t source_id)
{
    struct dxwl_data_source *source = find_source(source_id);

    if (source == NULL)
        return DXWL_ERR;
    if (!source->host) {
        if (source->resource != NULL)
            wl_resource_destroy(source->resource);
        return DXWL_OK;
    }
    if (host.current_source == source_id) {
        host.current_source = 0;
        broadcast_selection();
    }
    if (host.selection_offer != 0) {
        struct dxwl_data_offer *offer = find_offer(host.selection_offer);

        if (offer != NULL && offer->source == source_id) {
            free_offer(offer);
            host.selection_offer = 0;
        }
    }
    drop_offers_of(source_id);
    unlink_source(source);
    free(source);
    return DXWL_OK;
}

int dxwl_selection_offer(int32_t seat_id, int32_t offer_id)
{
    struct dxwl_data_offer *offer = find_offer(offer_id);
    struct dxwl_data_source *source;

    if (seat_id != host.seat.id || offer == NULL)
        return DXWL_ERR;
    source = find_source(offer->source);
    if (source == NULL)
        return DXWL_ERR;
    host.current_source = source->id;
    broadcast_selection();
    return DXWL_OK;
}

/* --- buffers -------------------------------------------------------------- */

int dxwl_buffer_copy(int32_t buffer_id, uint8_t *dst, int32_t dst_stride)
{
    struct dxwl_buffer *buffer = find_buffer(buffer_id);
    size_t row;

    if (buffer == NULL || dst == NULL)
        return -1;
    if (buffer->pool == NULL || buffer->pool->data == NULL)
        return 1;
    if (dst_stride < (int32_t)(buffer->width * 4))
        return -1;
    for (row = 0; row < buffer->height; row++) {
        size_t source = buffer->offset + row * buffer->stride;

        if (source + buffer->width * 4 > buffer->pool->size)
            break;
        memcpy(dst + row * (size_t)dst_stride, (const uint8_t *)buffer->pool->data + source,
               buffer->width * 4);
    }
    return DXWL_OK;
}

int dxwl_buffer_fd(int32_t buffer_id, int32_t *width, int32_t *height, int32_t *stride,
                   uint32_t *format, int32_t *fd)
{
    struct dxwl_buffer *buffer = find_buffer(buffer_id);
    int copy = -1;

    if (width != NULL)
        *width = 0;
    if (height != NULL)
        *height = 0;
    if (stride != NULL)
        *stride = 0;
    if (format != NULL)
        *format = 0;
    if (fd != NULL)
        *fd = -1;
    if (buffer == NULL || buffer->dmabuf_fd < 0)
        return DXWL_ERR;
    if (fd != NULL) {
        copy = dup(buffer->dmabuf_fd);
        if (copy < 0)
            return DXWL_ERR;
    }
    if (width != NULL)
        *width = (int32_t)buffer->width;
    if (height != NULL)
        *height = (int32_t)buffer->height;
    if (stride != NULL)
        *stride = (int32_t)buffer->stride;
    if (format != NULL)
        *format = buffer->format;
    if (fd != NULL)
        *fd = copy;
    return DXWL_OK;
}
