#include "internal.h"

/* --- input panel and virtual keyboard ------------------------------------- */

struct dxwl_input_panel_impl {
    void (*get_input_panel_surface)(struct wl_client *client, struct wl_resource *resource,
                                    uint32_t id, struct wl_resource *surface);
};

struct dxwl_input_panel_surface_impl {
    void (*set_toplevel)(struct wl_client *client, struct wl_resource *resource,
                         struct wl_resource *output, uint32_t position);
    void (*set_overlay_panel)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_vk_manager_impl {
    void (*create_virtual_keyboard)(struct wl_client *client, struct wl_resource *resource,
                                    struct wl_resource *seat, uint32_t id);
};

struct dxwl_vk_impl {
    void (*keymap)(struct wl_client *client, struct wl_resource *resource, uint32_t format,
                   int32_t fd, uint32_t size);
    void (*key)(struct wl_client *client, struct wl_resource *resource, uint32_t time,
                uint32_t key, uint32_t state);
    void (*modifiers)(struct wl_client *client, struct wl_resource *resource,
                      uint32_t depressed, uint32_t latched, uint32_t locked, uint32_t group);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

void input_panel_destroyed(struct wl_resource *resource)
{
    struct dxwl_input_panel *panel = wl_resource_get_user_data(resource);
    struct dxwl_input_panel **link = &host.input_panels;
    struct dxwl_surface *surface;

    if (panel == NULL)
        return;
    while (*link != NULL && *link != panel)
        link = &(*link)->next;
    if (*link != NULL)
        *link = panel->next;
    surface = find_surface(panel->surface);
    if (surface != NULL && surface->input_panel == resource)
        surface->input_panel = NULL;
    free(panel);
}

void input_panel_set_toplevel(struct wl_client *client, struct wl_resource *resource,
                                     struct wl_resource *output_resource, uint32_t position)
{
    struct dxwl_input_panel *panel = wl_resource_get_user_data(resource);
    struct dxwl_output_resource *entry = output_resource == NULL ? NULL :
                                         wl_resource_get_user_data(output_resource);

    UNUSED(client);
    if (panel == NULL)
        return;
    panel->output = entry == NULL || entry->output == NULL ? -1 : entry->output->id;
    panel->position = position;
    emit_event4(DXWL_EV_INPUT_PANEL, panel->id, panel->surface, 1, panel->output);
}

void input_panel_set_overlay(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_input_panel *panel = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (panel == NULL)
        return;
    emit_event4(DXWL_EV_INPUT_PANEL, panel->id, panel->surface, 2, 0);
}

static const struct dxwl_input_panel_surface_impl input_panel_surface_implementation = {
    .set_toplevel = input_panel_set_toplevel,
    .set_overlay_panel = input_panel_set_overlay,
};

void input_panel_get_surface(struct wl_client *client, struct wl_resource *resource,
                                    uint32_t id, struct wl_resource *surface_resource)
{
    struct dxwl_surface *surface = surface_resource == NULL ? NULL :
                                   wl_resource_get_user_data(surface_resource);
    struct dxwl_input_panel *panel = calloc(1, sizeof(*panel));

    if (panel == NULL || surface == NULL)
        return;
    panel->id = host.next_input_panel++;
    panel->surface = surface->id;
    panel->output = -1;
    panel->resource = wl_resource_create(client, &dxwl_input_panel_surface_v1_interface,
                                         wl_resource_get_version(resource), id);
    if (panel->resource == NULL) {
        free(panel);
        return;
    }
    surface->input_panel = panel->resource;
    wl_resource_set_implementation(panel->resource, &input_panel_surface_implementation, panel,
                                   input_panel_destroyed);
    panel->next = host.input_panels;
    host.input_panels = panel;
    emit_event4(DXWL_EV_INPUT_PANEL, panel->id, surface->id, 0, 0);
}

static const struct dxwl_input_panel_impl input_panel_implementation = {
    .get_input_panel_surface = input_panel_get_surface,
};

void bind_input_panel(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_input_panel_v1_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &input_panel_implementation, NULL, NULL);
}

void surface_release_input_roles(struct dxwl_surface *surface)
{
    struct dxwl_input_popup *popup;

    if (surface == NULL)
        return;
    for (popup = host.input_popups; popup != NULL; popup = popup->next) {
        if (popup->surface != NULL && wl_resource_get_user_data(popup->surface) == surface)
            popup->surface = NULL;
    }
    surface->input_popup = NULL;
    if (surface->input_panel != NULL) {
        struct dxwl_input_panel *panel;

        for (panel = host.input_panels; panel != NULL; panel = panel->next) {
            if (panel->resource == surface->input_panel) {
                panel->surface = -1;
                break;
            }
        }
        surface->input_panel = NULL;
    }
}

void vk_destroyed(struct wl_resource *resource)
{
    struct dxwl_virtual_keyboard *vk = wl_resource_get_user_data(resource);
    struct dxwl_virtual_keyboard **link = &host.virtual_keyboards;

    if (vk == NULL)
        return;
    while (*link != NULL && *link != vk)
        link = &(*link)->next;
    if (*link != NULL)
        *link = vk->next;
    emit_event(DXWL_EV_VIRTUAL_KEYBOARD, vk->id, 0);
    free(vk);
}

void vk_keymap(struct wl_client *client, struct wl_resource *resource, uint32_t format,
                      int32_t fd, uint32_t size)
{
    struct dxwl_virtual_keyboard *vk = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (fd >= 0)
        close(fd);
    if (vk == NULL)
        return;
    emit_event4(DXWL_EV_VK_KEYMAP, vk->id, (int32_t)format, (int32_t)size, 0);
}

void vk_key(struct wl_client *client, struct wl_resource *resource, uint32_t time,
                   uint32_t key, uint32_t state)
{
    struct dxwl_virtual_keyboard *vk = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (vk == NULL)
        return;
    emit_event4(DXWL_EV_VK_KEY, vk->id, (int32_t)time, (int32_t)key, (int32_t)state);
}

void vk_modifiers(struct wl_client *client, struct wl_resource *resource,
                         uint32_t depressed, uint32_t latched, uint32_t locked, uint32_t group)
{
    struct dxwl_virtual_keyboard *vk = wl_resource_get_user_data(resource);
    dxwl_event event;

    UNUSED(client);
    if (vk == NULL)
        return;
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_VK_MODS;
    event.a = vk->id;
    event.b = (int32_t)depressed;
    event.c = (int32_t)latched;
    event.d = (int32_t)locked;
    event.width = group;
    event.fd = -1;
    emit_record(&event);
}

void vk_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_vk_impl vk_implementation = {
    .keymap = vk_keymap,
    .key = vk_key,
    .modifiers = vk_modifiers,
    .destroy = vk_destroy,
};

void vk_manager_create(struct wl_client *client, struct wl_resource *resource,
                              struct wl_resource *seat, uint32_t id)
{
    struct dxwl_virtual_keyboard *vk = calloc(1, sizeof(*vk));

    UNUSED(seat);
    if (vk == NULL)
        return;
    vk->id = host.next_virtual_keyboard++;
    vk->resource = wl_resource_create(client, &dxwl_virtual_keyboard_v1_interface,
                                      wl_resource_get_version(resource), id);
    if (vk->resource == NULL) {
        free(vk);
        return;
    }
    wl_resource_set_implementation(vk->resource, &vk_implementation, vk, vk_destroyed);
    vk->next = host.virtual_keyboards;
    host.virtual_keyboards = vk;
    emit_event(DXWL_EV_VIRTUAL_KEYBOARD, vk->id, 1);
}

static const struct dxwl_vk_manager_impl vk_manager_implementation = {
    .create_virtual_keyboard = vk_manager_create,
};

void bind_virtual_keyboard_manager(struct wl_client *client, void *data, uint32_t version,
                                          uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_virtual_keyboard_manager_v1_interface,
                                  (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &vk_manager_implementation, NULL, NULL);
}

