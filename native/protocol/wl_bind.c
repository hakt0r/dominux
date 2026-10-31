#define _GNU_SOURCE

#include "wl_bind.h"

#include <dlfcn.h>
#include <stdarg.h>
#include <stddef.h>
#include <string.h>

#define DXWL_MAX_ARGS 16
#define DXWL_WL_SONAME "libwayland-server.so.0"

struct dxwl_api dxwl_api;

struct wl_interface dxwl_iface_compositor;
struct wl_interface dxwl_iface_subcompositor;
struct wl_interface dxwl_iface_subsurface;
struct wl_interface dxwl_iface_shm;
struct wl_interface dxwl_iface_shm_pool;
struct wl_interface dxwl_iface_buffer;
struct wl_interface dxwl_iface_surface;
struct wl_interface dxwl_iface_region;
struct wl_interface dxwl_iface_callback;
struct wl_interface dxwl_iface_seat;
struct wl_interface dxwl_iface_pointer;
struct wl_interface dxwl_iface_keyboard;
struct wl_interface dxwl_iface_output;
struct wl_interface dxwl_iface_data_device_manager;
struct wl_interface dxwl_iface_data_device;
struct wl_interface dxwl_iface_data_source;
struct wl_interface dxwl_iface_data_offer;

static void *wl_handle;

static int bind_symbol(void *handle, const char *name, void *slot, size_t size)
{
    void *symbol = dlsym(handle, name);

    if (symbol == NULL || size != sizeof(symbol))
        return -1;
    memcpy(slot, &symbol, size);
    return 0;
}

static int bind_interface(void *handle, const char *name, struct wl_interface *dst)
{
    const struct wl_interface *src = dlsym(handle, name);

    if (src == NULL)
        return -1;
    memcpy(dst, src, sizeof(*dst));
    return 0;
}

#define SYMBOL(field) \
    if (bind_symbol(wl_handle, "wl_" #field, &dxwl_api.field, sizeof(dxwl_api.field)) != 0) \
        return -1;

static int bind_symbols(void)
{
    SYMBOL(display_create)
    SYMBOL(display_destroy)
    SYMBOL(display_get_event_loop)
    SYMBOL(display_add_socket)
    SYMBOL(display_flush_clients)
    SYMBOL(display_add_client_created_listener)
    SYMBOL(display_next_serial)
    SYMBOL(event_loop_dispatch)
    SYMBOL(event_loop_get_fd)
    SYMBOL(global_create)
    SYMBOL(client_add_destroy_listener)
    SYMBOL(resource_create)
    SYMBOL(resource_set_implementation)
    SYMBOL(resource_get_user_data)
    SYMBOL(resource_set_user_data)
    SYMBOL(resource_get_client)
    SYMBOL(resource_get_version)
    SYMBOL(resource_get_id)
    SYMBOL(resource_get_interface)
    SYMBOL(resource_destroy)
    SYMBOL(resource_post_event_array)
    SYMBOL(resource_post_error)
    SYMBOL(resource_post_no_memory)
    return 0;
}

#define INTERFACE(name) \
    if (bind_interface(wl_handle, "wl_" #name "_interface", &dxwl_iface_##name) != 0) \
        return -1;

static int bind_interfaces(void)
{
    INTERFACE(compositor)
    INTERFACE(subcompositor)
    INTERFACE(subsurface)
    INTERFACE(shm)
    INTERFACE(shm_pool)
    INTERFACE(buffer)
    INTERFACE(surface)
    INTERFACE(region)
    INTERFACE(callback)
    INTERFACE(seat)
    INTERFACE(pointer)
    INTERFACE(keyboard)
    INTERFACE(output)
    INTERFACE(data_device_manager)
    INTERFACE(data_device)
    INTERFACE(data_source)
    INTERFACE(data_offer)
    return 0;
}

int dxwl_dyn_load(void)
{
    if (wl_handle != NULL)
        return 0;
    wl_handle = dlopen(DXWL_WL_SONAME, RTLD_NOW | RTLD_LOCAL);
    if (wl_handle == NULL)
        return -1;
    if (bind_symbols() != 0 || bind_interfaces() != 0) {
        dxwl_dyn_unload();
        return -1;
    }
    return 0;
}

void dxwl_dyn_unload(void)
{
    if (wl_handle != NULL)
        dlclose(wl_handle);
    wl_handle = NULL;
    memset(&dxwl_api, 0, sizeof(dxwl_api));
}

static union wl_argument take_argument(va_list *args, char code)
{
    union wl_argument value;

    memset(&value, 0, sizeof(value));
    switch (code) {
    case 'i':
        value.i = va_arg(*args, int);
        break;
    case 'u':
        value.u = va_arg(*args, unsigned int);
        break;
    case 'f':
        value.f = va_arg(*args, int);
        break;
    case 's':
        value.s = va_arg(*args, const char *);
        break;
    case 'o':
    case 'n':
        value.o = va_arg(*args, struct wl_object *);
        break;
    case 'a':
        value.a = va_arg(*args, struct wl_array *);
        break;
    case 'h':
        value.h = va_arg(*args, int);
        break;
    default:
        break;
    }
    return value;
}

void dxwl_dyn_post_event(struct wl_resource *resource, uint32_t opcode, ...)
{
    union wl_argument args[DXWL_MAX_ARGS];
    const struct wl_interface *interface = dxwl_api.resource_get_interface(resource);
    const char *signature;
    va_list ap;
    size_t count = 0;

    if (interface == NULL || (int)opcode >= interface->event_count)
        return;
    signature = interface->events[opcode].signature;
    va_start(ap, opcode);
    while (*signature != '\0' && count < DXWL_MAX_ARGS) {
        if (*signature == 'i' || *signature == 'u' || *signature == 'f' || *signature == 's' ||
            *signature == 'o' || *signature == 'n' || *signature == 'a' || *signature == 'h')
            args[count++] = take_argument(&ap, *signature);
        signature++;
    }
    va_end(ap);
    if (*signature != '\0')
        return;
    dxwl_api.resource_post_event_array(resource, opcode, args);
}
