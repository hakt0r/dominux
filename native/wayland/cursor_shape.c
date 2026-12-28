#include "internal.h"
struct dxwl_cursor_shape_manager_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*get_pointer)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                        struct wl_resource *pointer);
    void (*get_tablet_tool_v2)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                               struct wl_resource *tablet_tool);
};
struct dxwl_cursor_shape_device_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*set_shape)(struct wl_client *client, struct wl_resource *resource, uint32_t serial, uint32_t shape);
};
static void cursor_shape_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static void cursor_shape_device_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static void cursor_shape_device_set_shape(struct wl_client *client, struct wl_resource *resource, uint32_t serial,
                                          uint32_t shape)
{
    uint32_t limit = wl_resource_get_version(resource) >= 2 ? 36u : 34u;
    UNUSED(client);
    if (shape < 1u || shape > limit) {
        post_error(resource, 1u, "invalid cursor shape");
        return;
    }
    emit_event4(DXWL_EV_CURSOR_SHAPE, host.seat.id, (int32_t)serial, (int32_t)shape,
                (int32_t)(intptr_t)wl_resource_get_user_data(resource));
}
static const struct dxwl_cursor_shape_device_impl cursor_shape_device_implementation = {
    .destroy = cursor_shape_device_destroy,
    .set_shape = cursor_shape_device_set_shape,
};
static void cursor_shape_get_device(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                    struct wl_resource *pointer)
{
    struct wl_resource *device;
    int32_t device_id = host.next_cursor_shape_device++;
    if (!pointer_resource_valid(client, pointer)) {
        post_error(resource, 0u, "invalid wl_pointer");
        return;
    }
    device = wl_resource_create(client, &dxwl_cursor_shape_device_v1_interface, wl_resource_get_version(resource), id);
    if (device == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(device, &cursor_shape_device_implementation, (void *)(intptr_t)device_id, NULL);
}
static void cursor_shape_manager_get_pointer(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                             struct wl_resource *pointer)
{
    cursor_shape_get_device(client, resource, id, pointer);
}
static void cursor_shape_manager_get_tablet(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                            struct wl_resource *tablet_tool)
{
    UNUSED(tablet_tool);
    if (id == 0)
        return;
    post_error(resource, 0u, "tablet tools are not supported");
    UNUSED(client);
}
static const struct dxwl_cursor_shape_manager_impl cursor_shape_manager_implementation = {
    .destroy = cursor_shape_manager_destroy,
    .get_pointer = cursor_shape_manager_get_pointer,
    .get_tablet_tool_v2 = cursor_shape_manager_get_tablet,
};
void bind_cursor_shape_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;
    UNUSED(data);
    if (version > 2)
        version = 2;
    resource = wl_resource_create(client, &dxwl_cursor_shape_manager_v1_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &cursor_shape_manager_implementation, NULL, NULL);
}
