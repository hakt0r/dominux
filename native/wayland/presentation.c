#include "internal.h"

/* --- wp_presentation ------------------------------------------------------ */

struct dxwl_presentation_interface {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*feedback)(struct wl_client *client, struct wl_resource *resource,
                     struct wl_resource *surface, uint32_t id);
};

void presentation_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void presentation_feedback(struct wl_client *client, struct wl_resource *resource,
                                  struct wl_resource *surface_resource, uint32_t id)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(surface_resource);
    struct dxwl_presentation_feedback *feedback = calloc(1, sizeof(*feedback));

    if (feedback == NULL)
        return;
    feedback->id = host.next_presentation++;
    feedback->client = client;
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

void bind_presentation(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &wp_presentation_interface,
                                                      (int)version, id);

    UNUSED(data);
    if (resource == NULL)
        return;
    wl_resource_set_implementation(resource, &presentation_implementation, NULL, NULL);
    wl_resource_post_event(resource, 0, (unsigned int)CLOCK_MONOTONIC);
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
    wl_resource_post_event(resource, 1, tv_sec_hi, tv_sec_lo, tv_nsec, refresh, seq_hi, seq_lo, flags);
    wl_resource_destroy(resource);
    return DXWL_OK;
}

int dxwl_presentation_discarded(int32_t feedback_id)
{
    struct dxwl_presentation_feedback *feedback = find_feedback(feedback_id);
    struct wl_resource *resource;

    if (feedback == NULL)
        return DXWL_ERR;
    resource = feedback->resource;
    wl_resource_post_event(resource, 2);
    wl_resource_destroy(resource);
    return DXWL_OK;
}

struct wl_resource *output_resource_for(struct wl_client *client, int32_t output_id)
{
    struct dxwl_output *output = find_output(output_id);
    struct dxwl_output_resource *entry;

    if (output == NULL)
        return NULL;
    for (entry = output->resources; entry != NULL; entry = entry->next)
        if (wl_resource_get_client(entry->resource) == client)
            return entry->resource;
    return NULL;
}

int dxwl_presentation_sync_output(int32_t feedback_id, int32_t output_id)
{
    struct dxwl_presentation_feedback *feedback = find_feedback(feedback_id);
    struct wl_resource *output;

    if (feedback == NULL || feedback->resource == NULL)
        return DXWL_ERR;
    output = output_resource_for(feedback->client, output_id);
    if (output == NULL)
        return DXWL_ERR;
    wl_resource_post_event(feedback->resource, 0, output);
    return DXWL_OK;
}

