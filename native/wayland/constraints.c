#include "internal.h"

/* --- zwp_pointer_constraints_v1 ------------------------------------------- */

struct dxwl_pointer_constraints_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*lock_pointer)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                         struct wl_resource *surface, struct wl_resource *pointer,
                         struct wl_resource *region, uint32_t lifetime);
    void (*confine_pointer)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                            struct wl_resource *surface, struct wl_resource *pointer,
                            struct wl_resource *region, uint32_t lifetime);
};

struct dxwl_locked_pointer_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*set_cursor_position_hint)(struct wl_client *client, struct wl_resource *resource,
                                     int32_t x, int32_t y);
    void (*set_region)(struct wl_client *client, struct wl_resource *resource,
                       struct wl_resource *region);
};

struct dxwl_confined_pointer_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*set_region)(struct wl_client *client, struct wl_resource *resource,
                       struct wl_resource *region);
};

void constraint_region_emit(struct dxwl_constraint *constraint);

void constraint_region_copy(struct dxwl_constraint *constraint, struct wl_resource *region_resource)
{
    struct dxwl_region *region = region_resource == NULL ? NULL : wl_resource_get_user_data(region_resource);

    free(constraint->region);
    constraint->region = NULL;
    constraint->region_count = 0;
    constraint->region_set = region != NULL ? 1 : 0;
    if (region == NULL || region->count <= 0)
        return;
    constraint->region = calloc((size_t)region->count, sizeof(*constraint->region));
    if (constraint->region == NULL)
        return;
    constraint->region_count = region->count;
    memcpy(constraint->region, region->rects, (size_t)region->count * sizeof(*constraint->region));
}

void constraint_region_emit(struct dxwl_constraint *constraint)
{
    dxwl_event event;
    int index;

    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_CONSTRAINT_REGION;
    event.a = constraint->id;
    event.b = constraint->surface;
    event.c = -1;
    event.d = -1;
    event.width = 0;
    event.height = 0;
    event.format = (uint32_t)constraint->region_set;
    event.fd = -1;
    emit_record(&event);
    for (index = 0; index < constraint->region_count; index++) {
        const struct dxwl_rect *rect = &constraint->region[index];

        memset(&event, 0, sizeof(event));
        event.type = DXWL_EV_CONSTRAINT_REGION;
        event.a = constraint->id;
        event.b = constraint->surface;
        event.c = rect->x;
        event.d = rect->y;
        event.width = rect->width > 0 ? (uint32_t)rect->width : 0;
        event.height = rect->height > 0 ? (uint32_t)rect->height : 0;
        event.format = 0;
        event.fd = -1;
        emit_record(&event);
    }
}

struct dxwl_constraint *find_constraint(int32_t id)
{
    struct dxwl_constraint *constraint;

    for (constraint = host.constraints; constraint != NULL; constraint = constraint->next)
        if (constraint->id == id)
            return constraint;
    return NULL;
}

void constraint_send_state(struct dxwl_constraint *constraint, int active)
{
    if (constraint->resource == NULL)
        return;
    wl_resource_post_event(constraint->resource, active ? 0u : 1u);
}

void constraint_unlink_free(struct dxwl_constraint *constraint)
{
    struct dxwl_constraint **link = &host.constraints;

    while (*link != NULL && *link != constraint)
        link = &(*link)->next;
    if (*link != NULL)
        *link = constraint->next;
    free(constraint->region);
    free(constraint);
}

void constraint_resource_destroyed(struct wl_resource *resource)
{
    struct dxwl_constraint *constraint = wl_resource_get_user_data(resource);

    if (constraint == NULL)
        return;
    constraint->resource = NULL;
    emit_event4(DXWL_EV_CONSTRAINT_DEL, constraint->id, constraint->surface, 0, 0);
    constraint_unlink_free(constraint);
}

void constraint_surface_destroyed(int32_t surface_id)
{
    struct dxwl_constraint *constraint;

    for (constraint = host.constraints; constraint != NULL; constraint = constraint->next) {
        if (constraint->surface != surface_id)
            continue;
        if (constraint->active) {
            constraint->active = 0;
            constraint_send_state(constraint, 0);
        }
        constraint->defunct = 1;
    }
}

void constraint_pointer_leave(int32_t surface_id)
{
    struct dxwl_constraint *constraint;

    for (constraint = host.constraints; constraint != NULL; constraint = constraint->next) {
        if (constraint->surface != surface_id || !constraint->active)
            continue;
        constraint->active = 0;
        constraint_send_state(constraint, 0);
        if (constraint->lifetime == 1)
            constraint->defunct = 1;
    }
}

void constraint_destroy_request(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void constraint_hint_request(struct wl_client *client, struct wl_resource *resource,
                                    int32_t x, int32_t y)
{
    struct dxwl_constraint *constraint = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (constraint == NULL)
        return;
    constraint->hint_x = x;
    constraint->hint_y = y;
    constraint->hint_set = 1;
    emit_event4(DXWL_EV_CONSTRAINT_HINT, constraint->id, constraint->surface, x, y);
}

void constraint_set_region_request(struct wl_client *client, struct wl_resource *resource,
                                          struct wl_resource *region_resource)
{
    struct dxwl_constraint *constraint = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (constraint == NULL)
        return;
    if (region_resource != NULL && wl_resource_get_client(region_resource) != wl_resource_get_client(resource))
        return;
    constraint_region_copy(constraint, region_resource);
    constraint_region_emit(constraint);
}

static const struct dxwl_locked_pointer_impl locked_pointer_implementation = {
    .destroy = constraint_destroy_request,
    .set_cursor_position_hint = constraint_hint_request,
    .set_region = constraint_set_region_request,
};

static const struct dxwl_confined_pointer_impl confined_pointer_implementation = {
    .destroy = constraint_destroy_request,
    .set_region = constraint_set_region_request,
};

int pointer_resource_valid(struct wl_client *client, struct wl_resource *pointer)
{
    const struct wl_interface *iface;

    if (pointer == NULL || wl_resource_get_client(pointer) != client)
        return 0;
    iface = wl_resource_get_interface(pointer);
    return iface != NULL && strcmp(iface->name, "wl_pointer") == 0;
}

void constraint_create(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                              struct wl_resource *surface_resource, struct wl_resource *pointer_resource,
                              struct wl_resource *region_resource, uint32_t lifetime, int kind)
{
    struct dxwl_surface *surface = surface_resource == NULL ? NULL :
                                  wl_resource_get_user_data(surface_resource);
    struct dxwl_constraint *constraint;
    const struct wl_interface *iface;

    if (surface == NULL || wl_resource_get_client(surface_resource) != client ||
        !pointer_resource_valid(client, pointer_resource)) {
        post_error(resource, 1u, "invalid constraint objects");
        return;
    }
    if (region_resource != NULL && wl_resource_get_client(region_resource) != client) {
        post_error(resource, 1u, "invalid region");
        return;
    }
    for (constraint = host.constraints; constraint != NULL; constraint = constraint->next) {
        if (constraint->surface == surface->id && !constraint->defunct) {
            post_error(resource, 1u, "surface already constrained");
            return;
        }
    }
    if (lifetime != 1 && lifetime != 2)
        lifetime = 1;
    constraint = calloc(1, sizeof(*constraint));
    if (constraint == NULL)
        return;
    constraint->id = host.next_constraint++;
    constraint->client = client;
    constraint->surface = surface->id;
    constraint->kind = kind;
    constraint->lifetime = lifetime;
    iface = kind == 1 ? &dxwl_locked_pointer_v1_interface : &dxwl_confined_pointer_v1_interface;
    constraint->resource = wl_resource_create(client, iface, 1, id);
    if (constraint->resource == NULL) {
        free(constraint);
        return;
    }
    wl_resource_set_implementation(constraint->resource,
                                   kind == 1 ? (const void *)&locked_pointer_implementation :
                                               (const void *)&confined_pointer_implementation,
                                   constraint, constraint_resource_destroyed);
    constraint_region_copy(constraint, region_resource);
    constraint->next = host.constraints;
    host.constraints = constraint;
    emit_event4(DXWL_EV_POINTER_CONSTRAINT, constraint->surface, constraint->id, kind,
                (int32_t)lifetime);
    constraint_region_emit(constraint);
}

void pointer_constraints_lock(struct wl_client *client, struct wl_resource *resource,
                                     uint32_t id, struct wl_resource *surface,
                                     struct wl_resource *pointer, struct wl_resource *region,
                                     uint32_t lifetime)
{
    constraint_create(client, resource, id, surface, pointer, region, lifetime, 1);
}

void pointer_constraints_confine(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t id, struct wl_resource *surface,
                                        struct wl_resource *pointer, struct wl_resource *region,
                                        uint32_t lifetime)
{
    constraint_create(client, resource, id, surface, pointer, region, lifetime, 2);
}

void pointer_constraints_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_pointer_constraints_impl pointer_constraints_implementation = {
    .destroy = pointer_constraints_destroy,
    .lock_pointer = pointer_constraints_lock,
    .confine_pointer = pointer_constraints_confine,
};

void bind_pointer_constraints(struct wl_client *client, void *data, uint32_t version,
                                     uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_pointer_constraints_v1_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &pointer_constraints_implementation, NULL, NULL);
}

int dxwl_pointer_constraint_activate(int32_t constraint_id, int32_t active)
{
    struct dxwl_constraint *constraint = find_constraint(constraint_id);

    if (constraint == NULL || constraint->resource == NULL)
        return DXWL_ERR;
    if (active && constraint->defunct)
        return DXWL_ERR;
    if ((constraint->active != 0) == (active != 0))
        return DXWL_OK;
    constraint->active = active ? 1 : 0;
    constraint_send_state(constraint, active);
    if (!active && constraint->lifetime == 1)
        constraint->defunct = 1;
    return DXWL_OK;
}

