#include "internal.h"

/* --- idle inhibit and ext-idle-notify ------------------------------------- */

struct dxwl_idle_inhibit_manager_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*create_inhibitor)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                             struct wl_resource *surface);
};

struct dxwl_idle_inhibitor_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_idle_notifier_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*get_idle_notification)(struct wl_client *client, struct wl_resource *resource,
                                  uint32_t id, uint32_t timeout, struct wl_resource *seat);
    void (*get_input_idle_notification)(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t id, uint32_t timeout, struct wl_resource *seat);
};

struct dxwl_idle_notification_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

void idle_inhibitor_destroyed(struct wl_resource *resource)
{
    struct dxwl_idle_inhibitor *inhibitor = wl_resource_get_user_data(resource);
    struct dxwl_idle_inhibitor **link = &host.idle_inhibitors;

    if (inhibitor == NULL)
        return;
    while (*link != NULL && *link != inhibitor)
        link = &(*link)->next;
    if (*link != NULL)
        *link = inhibitor->next;
    emit_event(DXWL_EV_IDLE_INHIBIT, inhibitor->id, -1);
    free(inhibitor);
}

void idle_inhibitor_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_idle_inhibitor_impl idle_inhibitor_implementation = {
    .destroy = idle_inhibitor_destroy,
};

void idle_inhibit_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void idle_inhibit_manager_create(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t id, struct wl_resource *surface_resource)
{
    struct dxwl_surface *surface = surface_resource == NULL ? NULL :
                                   wl_resource_get_user_data(surface_resource);
    struct dxwl_idle_inhibitor *inhibitor = calloc(1, sizeof(*inhibitor));

    if (inhibitor == NULL || surface == NULL)
        return;
    inhibitor->id = host.next_idle_inhibitor++;
    inhibitor->surface = surface->id;
    inhibitor->resource = wl_resource_create(client, &dxwl_idle_inhibitor_v1_interface,
                                             wl_resource_get_version(resource), id);
    if (inhibitor->resource == NULL) {
        free(inhibitor);
        return;
    }
    wl_resource_set_implementation(inhibitor->resource, &idle_inhibitor_implementation, inhibitor,
                                   idle_inhibitor_destroyed);
    inhibitor->next = host.idle_inhibitors;
    host.idle_inhibitors = inhibitor;
    emit_event(DXWL_EV_IDLE_INHIBIT, inhibitor->id, surface->id);
}

static const struct dxwl_idle_inhibit_manager_impl idle_inhibit_manager_implementation = {
    .destroy = idle_inhibit_manager_destroy,
    .create_inhibitor = idle_inhibit_manager_create,
};

void bind_idle_inhibit_manager(struct wl_client *client, void *data, uint32_t version,
                                      uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_idle_inhibit_manager_v1_interface, (int)version,
                                  id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &idle_inhibit_manager_implementation, NULL, NULL);
}

void idle_notification_destroyed(struct wl_resource *resource)
{
    struct dxwl_idle_notification *notification = wl_resource_get_user_data(resource);
    struct dxwl_idle_notification **link = &host.idle_notifications;

    if (notification == NULL)
        return;
    while (*link != NULL && *link != notification)
        link = &(*link)->next;
    if (*link != NULL)
        *link = notification->next;
    emit_event(DXWL_EV_IDLE_NOTIFICATION_DEL, notification->id, 0);
    free(notification);
}

void idle_notification_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_idle_notification_impl idle_notification_implementation = {
    .destroy = idle_notification_destroy,
};

void idle_notifier_create(struct wl_client *client, struct wl_resource *resource,
                                 uint32_t id, uint32_t timeout, int kind)
{
    struct dxwl_idle_notification *notification = calloc(1, sizeof(*notification));

    if (notification == NULL)
        return;
    notification->id = host.next_idle_notification++;
    notification->timeout = timeout;
    notification->kind = kind;
    notification->resource = wl_resource_create(client, &dxwl_ext_idle_notification_v1_interface,
                                                wl_resource_get_version(resource), id);
    if (notification->resource == NULL) {
        free(notification);
        return;
    }
    wl_resource_set_implementation(notification->resource, &idle_notification_implementation,
                                   notification, idle_notification_destroyed);
    notification->next = host.idle_notifications;
    host.idle_notifications = notification;
    emit_event4(DXWL_EV_IDLE_NOTIFICATION, notification->id, (int32_t)timeout, kind, 0);
}

void idle_notifier_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                              uint32_t timeout, struct wl_resource *seat)
{
    UNUSED(seat);
    idle_notifier_create(client, resource, id, timeout, 0);
}

void idle_notifier_get_input(struct wl_client *client, struct wl_resource *resource,
                                    uint32_t id, uint32_t timeout, struct wl_resource *seat)
{
    UNUSED(seat);
    idle_notifier_create(client, resource, id, timeout, 1);
}

void idle_notifier_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_idle_notifier_impl idle_notifier_implementation = {
    .destroy = idle_notifier_destroy,
    .get_idle_notification = idle_notifier_get,
    .get_input_idle_notification = idle_notifier_get_input,
};

void bind_idle_notifier(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 2)
        version = 2;
    resource = wl_resource_create(client, &dxwl_ext_idle_notifier_v1_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &idle_notifier_implementation, NULL, NULL);
}

int find_idle_notification(int32_t id, struct dxwl_idle_notification **out)
{
    struct dxwl_idle_notification *notification;

    for (notification = host.idle_notifications; notification != NULL;
         notification = notification->next) {
        if (notification->id != id)
            continue;
        if (notification->resource == NULL)
            return DXWL_ERR;
        if (out != NULL)
            *out = notification;
        return DXWL_OK;
    }
    return DXWL_ERR;
}

int dxwl_idle_notification_idled(int32_t id)
{
    struct dxwl_idle_notification *notification = NULL;

    if (find_idle_notification(id, &notification) != DXWL_OK)
        return DXWL_ERR;
    wl_resource_post_event(notification->resource, 0);
    return DXWL_OK;
}

int dxwl_idle_notification_resumed(int32_t id)
{
    struct dxwl_idle_notification *notification = NULL;

    if (find_idle_notification(id, &notification) != DXWL_OK)
        return DXWL_ERR;
    wl_resource_post_event(notification->resource, 1);
    return DXWL_OK;
}

