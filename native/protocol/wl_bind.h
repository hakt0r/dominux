/*
 * wl_bind.h — libwayland-server loaded at runtime, not linked.
 *
 * The generated xdg-shell marshalers name core wayland symbols (`wl_*`) that
 * would otherwise become undefined references in our shared object and force a
 * hard link dependency. Every symbol is therefore resolved with `dlsym` inside
 * `dxwl_dyn_load()`, and the protocol headers are included with the name macros
 * below so their inline senders reach the same table.
 */
#ifndef DOMINUX_WL_BIND_H
#define DOMINUX_WL_BIND_H

/* Must precede the headers: their inline senders are compiled with it. */
#define wl_resource_post_event dxwl_dyn_post_event

#include <wayland-server-core.h>
#include <wayland-server-protocol.h>

extern struct wl_interface dxwl_iface_compositor;
extern struct wl_interface dxwl_iface_subcompositor;
extern struct wl_interface dxwl_iface_subsurface;
extern struct wl_interface dxwl_iface_shm;
extern struct wl_interface dxwl_iface_shm_pool;
extern struct wl_interface dxwl_iface_buffer;
extern struct wl_interface dxwl_iface_surface;
extern struct wl_interface dxwl_iface_region;
extern struct wl_interface dxwl_iface_callback;
extern struct wl_interface dxwl_iface_seat;
extern struct wl_interface dxwl_iface_pointer;
extern struct wl_interface dxwl_iface_keyboard;
extern struct wl_interface dxwl_iface_output;
extern struct wl_interface dxwl_iface_data_device_manager;
extern struct wl_interface dxwl_iface_data_device;
extern struct wl_interface dxwl_iface_data_source;
extern struct wl_interface dxwl_iface_data_offer;

struct dxwl_api {
    struct wl_display *(*display_create)(void);
    void (*display_destroy)(struct wl_display *display);
    struct wl_event_loop *(*display_get_event_loop)(struct wl_display *display);
    int (*display_add_socket)(struct wl_display *display, const char *name);
    void (*display_flush_clients)(struct wl_display *display);
    void (*display_add_client_created_listener)(struct wl_display *display, struct wl_listener *listener);
    uint32_t (*display_next_serial)(struct wl_display *display);
    int (*event_loop_dispatch)(struct wl_event_loop *loop, int timeout);
    int (*event_loop_get_fd)(struct wl_event_loop *loop);
    struct wl_global *(*global_create)(struct wl_display *display, const struct wl_interface *interface,
                                       int version, void *data, wl_global_bind_func_t bind);
    struct wl_listener *(*client_add_destroy_listener)(struct wl_client *client, struct wl_listener *listener);
    struct wl_resource *(*resource_create)(struct wl_client *client, const struct wl_interface *interface,
                                           int version, uint32_t id);
    void (*resource_set_implementation)(struct wl_resource *resource, const void *implementation, void *data,
                                        wl_resource_destroy_func_t destroy);
    void *(*resource_get_user_data)(struct wl_resource *resource);
    void (*resource_set_user_data)(struct wl_resource *resource, void *data);
    struct wl_client *(*resource_get_client)(struct wl_resource *resource);
    int (*resource_get_version)(const struct wl_resource *resource);
    uint32_t (*resource_get_id)(const struct wl_resource *resource);
    const struct wl_interface *(*resource_get_interface)(struct wl_resource *resource);
    void (*resource_destroy)(struct wl_resource *resource);
    void (*resource_post_event_array)(struct wl_resource *resource, uint32_t opcode, union wl_argument *args);
    void (*resource_post_error)(struct wl_resource *resource, uint32_t code, const char *message, ...);
    void (*resource_post_no_memory)(struct wl_resource *resource);
};

extern struct dxwl_api dxwl_api;

int dxwl_dyn_load(void);
void dxwl_dyn_unload(void);

void dxwl_dyn_post_event(struct wl_resource *resource, uint32_t opcode, ...);

/* After inclusion the rest of the host spells core wayland calls plainly. */
#define wl_display_create dxwl_api.display_create
#define wl_display_destroy dxwl_api.display_destroy
#define wl_display_get_event_loop dxwl_api.display_get_event_loop
#define wl_display_add_socket dxwl_api.display_add_socket
#define wl_display_flush_clients dxwl_api.display_flush_clients
#define wl_display_add_client_created_listener dxwl_api.display_add_client_created_listener
#define wl_display_next_serial dxwl_api.display_next_serial
#define wl_event_loop_dispatch dxwl_api.event_loop_dispatch
#define wl_event_loop_get_fd dxwl_api.event_loop_get_fd
#define wl_global_create dxwl_api.global_create
#define wl_client_add_destroy_listener dxwl_api.client_add_destroy_listener
#define wl_resource_create dxwl_api.resource_create
#define wl_resource_set_implementation dxwl_api.resource_set_implementation
#define wl_resource_get_user_data dxwl_api.resource_get_user_data
#define wl_resource_set_user_data dxwl_api.resource_set_user_data
#define wl_resource_get_client dxwl_api.resource_get_client
#define wl_resource_get_version dxwl_api.resource_get_version
#define wl_resource_get_id dxwl_api.resource_get_id
#define wl_resource_get_interface dxwl_api.resource_get_interface
#define wl_resource_destroy dxwl_api.resource_destroy
#define wl_resource_post_event_array dxwl_api.resource_post_event_array
#define wl_resource_post_error dxwl_api.resource_post_error
#define wl_resource_post_no_memory dxwl_api.resource_post_no_memory

#endif
