#include "pw.h"

#include <stdio.h>
#include <string.h>
#include <spa/param/profile.h>
#include <spa/param/props.h>
#include <spa/param/route.h>
#include <spa/pod/builder.h>

#define DXPW_MAX_VOLUMES 32
#define DXPW_MILLI_MAX 10000
#define DXPW_MILLI_UNIT 1000.0f

typedef enum {
    DXPW_ACTION_VOLUME,
    DXPW_ACTION_MUTE,
    DXPW_ACTION_PROFILE,
    DXPW_ACTION_PORT,
    DXPW_ACTION_DEFAULT,
} dxpw_action_kind;

typedef struct {
    int kind;
    int id;
    int arg;
    int channels;
    int direction;
    int device;
    char name[DXPW_TEXT];
} dxpw_action;

static dxpw_node *node_for(dxpw *self, int id, int *channels)
{
    dxpw_node *node = NULL;
    int slot;

    pthread_mutex_lock(&self->lock);
    for (slot = 0; slot < DXPW_MAX_NODES; slot++) {
        dxpw_node *candidate = self->nodes[slot];
        if (candidate == NULL || candidate->id != (uint32_t)id) continue;
        node = candidate;
        *channels = candidate->channels > 0 && candidate->channels <= DXPW_MAX_VOLUMES ? (int)candidate->channels : 1;
        break;
    }
    pthread_mutex_unlock(&self->lock);
    return node;
}

static dxpw_device *device_for(dxpw *self, int id)
{
    dxpw_device *device;

    pthread_mutex_lock(&self->lock);
    device = dxpw_device_of(self, (uint32_t)id);
    pthread_mutex_unlock(&self->lock);
    return device;
}

static int send_volume(dxpw_node *node, int channels, float volume)
{
    uint8_t buffer[2048];
    float values[DXPW_MAX_VOLUMES];
    struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(buffer, sizeof(buffer));
    struct spa_pod *pod;
    int index;

    for (index = 0; index < DXPW_MAX_VOLUMES; index++)
        values[index] = volume;
    if (channels < 1) channels = 1;
    spa_pod_builder_add_object(&builder, SPA_TYPE_OBJECT_Props, SPA_PARAM_Props, SPA_PROP_volume, SPA_POD_Float(volume),
                               SPA_PROP_channelVolumes, SPA_POD_Array(sizeof(float), SPA_TYPE_Float, channels, values));
    pod = spa_pod_builder_deref(&builder, 0);
    if (pod == NULL) return -1;
    return pw_node_set_param((struct pw_node *)node->proxy, SPA_PARAM_Props, 0, pod);
}

static int send_mute(dxpw_node *node, int mute)
{
    uint8_t buffer[256];
    struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(buffer, sizeof(buffer));
    struct spa_pod *pod;

    spa_pod_builder_add_object(&builder, SPA_TYPE_OBJECT_Props, SPA_PARAM_Props, SPA_PROP_mute,
                               SPA_POD_Bool(mute != 0), SPA_PROP_softMute, SPA_POD_Bool(mute != 0));
    pod = spa_pod_builder_deref(&builder, 0);
    if (pod == NULL) return -1;
    return pw_node_set_param((struct pw_node *)node->proxy, SPA_PARAM_Props, 0, pod);
}

static void patch_profile(dxpw *self, dxpw_device *device, int profile)
{
    pthread_mutex_lock(&self->lock);
    device->profile = profile;
    dxpw_dirty(self);
    pthread_mutex_unlock(&self->lock);
}

static void patch_port(dxpw *self, dxpw_device *device, int direction, int index)
{
    uint32_t slot;

    pthread_mutex_lock(&self->lock);
    for (slot = 0; slot < device->n_ports; slot++) {
        dxpw_port *port = &device->ports[slot];
        if (port->direction == direction) port->active = port->index == index;
    }
    dxpw_dirty(self);
    pthread_mutex_unlock(&self->lock);
}

static void escape(char *dest, size_t size, const char *value)
{
    size_t used = 0;

    while (*value != '\0' && used + 2 < size) {
        if (*value == '"' || *value == '\\') dest[used++] = '\\';
        dest[used++] = *value++;
    }
    dest[used] = '\0';
}

static int run_action(struct spa_loop *loop, bool async, uint32_t seq, const void *data, size_t size, void *user_data)
{
    dxpw *self = user_data;
    const dxpw_action *action = data;
    dxpw_node *node;
    dxpw_device *device;
    int channels = 1;

    (void)loop;
    (void)async;
    (void)seq;
    if (action == NULL || size < sizeof(*action)) return -1;
    switch (action->kind) {
    case DXPW_ACTION_VOLUME:
        node = node_for(self, action->id, &channels);
        return node == NULL ? -1 : send_volume(node, action->channels, (float)action->arg / DXPW_MILLI_UNIT);
    case DXPW_ACTION_MUTE:
        node = node_for(self, action->id, &channels);
        return node == NULL ? -1 : send_mute(node, action->arg != 0);
    case DXPW_ACTION_PROFILE: {
        uint8_t buffer[512];
        struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(buffer, sizeof(buffer));
        struct spa_pod *pod;
        int result = -1;

        device = device_for(self, action->id);
        if (device == NULL) return -1;
        spa_pod_builder_add_object(&builder, SPA_TYPE_OBJECT_ParamProfile, SPA_PARAM_Profile, SPA_PARAM_PROFILE_index,
                                   SPA_POD_Int(action->arg), SPA_PARAM_PROFILE_save, SPA_POD_Bool(true));
        pod = spa_pod_builder_deref(&builder, 0);
        if (pod != NULL) result = pw_device_set_param((struct pw_device *)device->proxy, SPA_PARAM_Profile, 0, pod);
        if (result >= 0) patch_profile(self, device, action->arg);
        return result;
    }
    case DXPW_ACTION_PORT: {
        uint8_t buffer[512];
        struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(buffer, sizeof(buffer));
        struct spa_pod *pod;
        int result = -1;

        device = device_for(self, action->id);
        if (device == NULL) return -1;
        spa_pod_builder_add_object(&builder, SPA_TYPE_OBJECT_ParamRoute, SPA_PARAM_Route, SPA_PARAM_ROUTE_index,
                                   SPA_POD_Int(action->arg), SPA_PARAM_ROUTE_direction, SPA_POD_Id(action->direction),
                                   SPA_PARAM_ROUTE_device, SPA_POD_Int(action->device), SPA_PARAM_ROUTE_save,
                                   SPA_POD_Bool(true));
        pod = spa_pod_builder_deref(&builder, 0);
        if (pod != NULL) result = pw_device_set_param((struct pw_device *)device->proxy, SPA_PARAM_Route, 0, pod);
        if (result >= 0) patch_port(self, device, action->direction, action->arg);
        return result;
    }
    case DXPW_ACTION_DEFAULT: {
        char escaped[DXPW_TEXT * 2];
        char value[DXPW_TEXT * 2 + 24];
        const char *key = action->arg ? "default.audio.source" : "default.audio.sink";
        int result;

        if (self->metadata == NULL) return -1;
        escape(escaped, sizeof(escaped), action->name);
        snprintf(value, sizeof(value), "{\"name\":\"%s\"}", escaped);
        result = pw_metadata_set_property(self->metadata, 0, key, "Spa:String:JSON", value);
        return result < 0 ? -1 : 0;
    }
    default:
        return -1;
    }
}

static int enqueue_action(dxpw *self, const dxpw_action *action)
{
    struct pw_loop *loop;
    int result;

    if (!self->open || self->loop == NULL) return -1;
    loop = pw_thread_loop_get_loop(self->loop);
    if (loop == NULL) return -1;
    /* Async invoke copies the small action payload and returns immediately;
       the PipeWire loop thread performs the actual object call later. */
    result = pw_loop_invoke(loop, run_action, 0, action, sizeof(*action), false, self);
    return result < 0 ? -1 : 0;
}

int dxpw_set_volume(int id, int milli)
{
    dxpw *self = &dxpw_global;
    dxpw_node *node;
    dxpw_action action;
    int channels = 1;

    if (milli < 0) milli = 0;
    if (milli > DXPW_MILLI_MAX) milli = DXPW_MILLI_MAX;
    if (!self->open || self->loop == NULL) return -1;
    node = node_for(self, id, &channels);
    if (node == NULL) return -1;
    memset(&action, 0, sizeof(action));
    action.kind = DXPW_ACTION_VOLUME;
    action.id = id;
    action.arg = milli;
    action.channels = channels;
    return enqueue_action(self, &action);
}

int dxpw_set_mute(int id, int mute)
{
    dxpw *self = &dxpw_global;
    dxpw_node *node;
    dxpw_action action;
    int channels = 1;

    if (!self->open || self->loop == NULL) return -1;
    node = node_for(self, id, &channels);
    if (node == NULL) return -1;
    memset(&action, 0, sizeof(action));
    action.kind = DXPW_ACTION_MUTE;
    action.id = id;
    action.arg = mute != 0 ? 1 : 0;
    return enqueue_action(self, &action);
}

int dxpw_set_profile(int id, int profile)
{
    dxpw *self = &dxpw_global;
    dxpw_device *device;
    dxpw_action action;

    if (!self->open || self->loop == NULL) return -1;
    device = device_for(self, id);
    if (device == NULL) return -1;
    memset(&action, 0, sizeof(action));
    action.kind = DXPW_ACTION_PROFILE;
    action.id = id;
    action.arg = profile;
    return enqueue_action(self, &action);
}

int dxpw_set_port(int id, int index)
{
    dxpw *self = &dxpw_global;
    dxpw_device *device;
    dxpw_port *port = NULL;
    dxpw_action action;
    uint32_t slot;

    if (!self->open || self->loop == NULL) return -1;
    pthread_mutex_lock(&self->lock);
    device = dxpw_device_of(self, (uint32_t)id);
    for (slot = 0; device != NULL && slot < device->n_ports; slot++) {
        if (device->ports[slot].index == index) port = &device->ports[slot];
    }
    if (port != NULL) {
        memset(&action, 0, sizeof(action));
        action.kind = DXPW_ACTION_PORT;
        action.id = id;
        action.arg = port->index;
        action.direction = port->direction;
        action.device = port->device;
    }
    pthread_mutex_unlock(&self->lock);
    if (port == NULL) return -1;
    return enqueue_action(self, &action);
}

int dxpw_set_default(const char *name, int source)
{
    dxpw *self = &dxpw_global;
    dxpw_action action;

    if (name == NULL) return -1;
    if (!self->open || self->loop == NULL) return -1;
    pthread_mutex_lock(&self->lock);
    if (self->metadata == NULL) {
        pthread_mutex_unlock(&self->lock);
        return -1;
    }
    pthread_mutex_unlock(&self->lock);
    memset(&action, 0, sizeof(action));
    action.kind = DXPW_ACTION_DEFAULT;
    action.arg = source != 0 ? 1 : 0;
    snprintf(action.name, sizeof(action.name), "%s", name);
    return enqueue_action(self, &action);
}

static int run_reconcile(struct spa_loop *loop, bool async, uint32_t seq, const void *data, size_t size,
                         void *user_data)
{
    dxpw *self = user_data;
    uint32_t node_ids[1] = {SPA_PARAM_Props};
    uint32_t device_ids[2] = {SPA_PARAM_Profile, SPA_PARAM_Route};
    uint32_t device_params[4] = {SPA_PARAM_Profile, SPA_PARAM_Route, SPA_PARAM_EnumProfile, SPA_PARAM_EnumRoute};
    uint32_t slot;

    (void)loop;
    (void)async;
    (void)seq;
    (void)data;
    (void)size;
    pthread_mutex_lock(&self->lock);
    for (slot = 0; slot < DXPW_MAX_NODES; slot++) {
        dxpw_node *node = self->nodes[slot];
        if (node == NULL) continue;
        pw_node_subscribe_params((struct pw_node *)node->proxy, node_ids, 1);
        pw_node_enum_params((struct pw_node *)node->proxy, 0, SPA_PARAM_Props, 0, -1, NULL);
    }
    for (slot = 0; slot < DXPW_MAX_DEVICES; slot++) {
        dxpw_device *device = self->devices[slot];
        uint32_t index;
        if (device == NULL) continue;
        pw_device_subscribe_params((struct pw_device *)device->proxy, device_ids, 2);
        for (index = 0; index < 4; index++) {
            pw_device_enum_params((struct pw_device *)device->proxy, 0, device_params[index], 0, -1, NULL);
        }
    }
    pthread_mutex_unlock(&self->lock);
    dxpw_levels_retarget(self);
    return 0;
}

int dxpw_reconcile(void)
{
    dxpw *self = &dxpw_global;
    struct pw_loop *loop;
    int result;

    if (!self->open || self->loop == NULL) return -1;
    loop = pw_thread_loop_get_loop(self->loop);
    if (loop == NULL) return -1;
    result = pw_loop_invoke(loop, run_reconcile, 0, NULL, 0, false, self);
    return result < 0 ? -1 : 0;
}

const char *dxpw_error(void) { return dxpw_global.error; }
