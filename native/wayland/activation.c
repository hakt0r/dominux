#include "internal.h"

/* --- xdg_activation_v1 ---------------------------------------------------- */

struct dxwl_activation_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*get_activation_token)(struct wl_client *client, struct wl_resource *resource, uint32_t id);
    void (*activate)(struct wl_client *client, struct wl_resource *resource, const char *token,
                     struct wl_resource *surface);
};

struct dxwl_activation_token_impl {
    void (*set_serial)(struct wl_client *client, struct wl_resource *resource, uint32_t serial,
                       struct wl_resource *seat);
    void (*set_app_id)(struct wl_client *client, struct wl_resource *resource, const char *app_id);
    void (*set_surface)(struct wl_client *client, struct wl_resource *resource,
                        struct wl_resource *surface);
    void (*commit)(struct wl_client *client, struct wl_resource *resource);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

void activation_token_destroyed(struct wl_resource *resource)
{
    struct dxwl_activation_token *token = wl_resource_get_user_data(resource);
    struct dxwl_activation_token **link = &host.activation_tokens;

    if (token == NULL)
        return;
    while (*link != NULL && *link != token)
        link = &(*link)->next;
    if (*link != NULL)
        *link = token->next;
    free(token);
}

void activation_token_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void activation_token_set_serial(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t serial, struct wl_resource *seat)
{
    struct dxwl_activation_token *token = wl_resource_get_user_data(resource);

    UNUSED(client);
    UNUSED(seat);
    if (token != NULL)
        token->serial = serial;
}

void activation_token_set_app_id(struct wl_client *client, struct wl_resource *resource,
                                        const char *app_id)
{
    struct dxwl_activation_token *token = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (token != NULL)
        snprintf(token->app_id, sizeof(token->app_id), "%s", app_id == NULL ? "" : app_id);
}

void activation_token_set_surface(struct wl_client *client, struct wl_resource *resource,
                                         struct wl_resource *surface_resource)
{
    struct dxwl_activation_token *token = wl_resource_get_user_data(resource);
    struct dxwl_surface *surface = surface_resource == NULL ? NULL :
                                   wl_resource_get_user_data(surface_resource);

    UNUSED(client);
    if (token != NULL)
        token->surface = surface == NULL ? -1 : surface->id;
}

void activation_token_commit(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_activation_token *token = wl_resource_get_user_data(resource);
    char text[64];
    dxwl_event event;

    UNUSED(client);
    if (token == NULL)
        return;
    if (token->committed) {
        post_error(resource, 0, "activation token already committed");
        return;
    }
    token->committed = 1;
    snprintf(text, sizeof(text), "dominux-activate-%d", token->id);
    wl_resource_post_event(resource, 0, text);
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_ACTIVATION_TOKEN;
    event.a = token->id;
    event.b = (int32_t)token->serial;
    event.c = token->surface;
    event.d = token->seat;
    event.fd = -1;
    set_text(&event, token->app_id);
    emit_record(&event);
}

static const struct dxwl_activation_token_impl activation_token_implementation = {
    .set_serial = activation_token_set_serial,
    .set_app_id = activation_token_set_app_id,
    .set_surface = activation_token_set_surface,
    .commit = activation_token_commit,
    .destroy = activation_token_destroy,
};

void activation_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void activation_get_token(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_activation_token *token = calloc(1, sizeof(*token));

    if (token == NULL)
        return;
    token->id = host.next_activation_token++;
    token->client = client;
    token->seat = host.seat.id;
    token->surface = -1;
    token->resource = wl_resource_create(client, &dxwl_activation_token_v1_interface,
                                         wl_resource_get_version(resource), id);
    if (token->resource == NULL) {
        free(token);
        return;
    }
    wl_resource_set_implementation(token->resource, &activation_token_implementation, token,
                                   activation_token_destroyed);
    token->next = host.activation_tokens;
    host.activation_tokens = token;
}

void activation_activate(struct wl_client *client, struct wl_resource *resource,
                                const char *token, struct wl_resource *surface_resource)
{
    struct dxwl_surface *surface = surface_resource == NULL ? NULL :
                                   wl_resource_get_user_data(surface_resource);
    dxwl_event event;

    UNUSED(client);
    UNUSED(resource);
    if (surface == NULL)
        return;
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_ACTIVATE;
    event.a = surface->id;
    event.b = surface_client_id(surface);
    event.fd = -1;
    set_text(&event, token == NULL ? "" : token);
    emit_record(&event);
}

static const struct dxwl_activation_impl activation_implementation = {
    .destroy = activation_destroy,
    .get_activation_token = activation_get_token,
    .activate = activation_activate,
};

void bind_activation(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_activation_v1_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &activation_implementation, NULL, NULL);
}

