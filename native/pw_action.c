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

static int lock_loop(dxpw *self)
{
    if (!self->open || self->loop == NULL) return -1;
    pw_thread_loop_lock(self->loop);
    return 0;
}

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
                               SPA_POD_Bool(mute != 0));
    pod = spa_pod_builder_deref(&builder, 0);
    if (pod == NULL) return -1;
    return pw_node_set_param((struct pw_node *)node->proxy, SPA_PARAM_Props, 0, pod);
}

int dxpw_set_volume(int id, int milli)
{
    dxpw *self = &dxpw_global;
    dxpw_node *node;
    int channels = 1;
    int result;

    if (milli < 0) milli = 0;
    if (milli > DXPW_MILLI_MAX) milli = DXPW_MILLI_MAX;
    if (lock_loop(self) < 0) return -1;
    node = node_for(self, id, &channels);
    result = node == NULL ? -1 : send_volume(node, channels, (float)milli / DXPW_MILLI_UNIT);
    pw_thread_loop_unlock(self->loop);
    return result;
}

int dxpw_set_mute(int id, int mute)
{
    dxpw *self = &dxpw_global;
    dxpw_node *node;
    int channels = 1;
    int result;

    if (lock_loop(self) < 0) return -1;
    node = node_for(self, id, &channels);
    result = node == NULL ? -1 : send_mute(node, mute != 0);
    pw_thread_loop_unlock(self->loop);
    return result;
}

int dxpw_set_profile(int id, int profile)
{
    dxpw *self = &dxpw_global;
    dxpw_device *device;
    uint8_t buffer[512];
    struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(buffer, sizeof(buffer));
    struct spa_pod *pod;
    int result = -1;

    if (lock_loop(self) < 0) return -1;
    pthread_mutex_lock(&self->lock);
    device = dxpw_device_of(self, (uint32_t)id);
    pthread_mutex_unlock(&self->lock);
    if (device != NULL) {
        spa_pod_builder_add_object(&builder, SPA_TYPE_OBJECT_ParamProfile, SPA_PARAM_Profile, SPA_PARAM_PROFILE_index,
                                   SPA_POD_Int(profile), SPA_PARAM_PROFILE_save, SPA_POD_Bool(true));
        pod = spa_pod_builder_deref(&builder, 0);
        if (pod != NULL) result = pw_device_set_param((struct pw_device *)device->proxy, SPA_PARAM_Profile, 0, pod);
    }
    pw_thread_loop_unlock(self->loop);
    return result;
}

int dxpw_set_port(int id, int index)
{
    dxpw *self = &dxpw_global;
    dxpw_device *device;
    dxpw_port *port = NULL;
    uint8_t buffer[512];
    struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(buffer, sizeof(buffer));
    struct spa_pod *pod;
    uint32_t slot;
    int result = -1;

    if (lock_loop(self) < 0) return -1;
    pthread_mutex_lock(&self->lock);
    device = dxpw_device_of(self, (uint32_t)id);
    for (slot = 0; device != NULL && slot < device->n_ports; slot++) {
        if (device->ports[slot].index == index) port = &device->ports[slot];
    }
    pthread_mutex_unlock(&self->lock);
    if (port != NULL) {
        spa_pod_builder_add_object(&builder, SPA_TYPE_OBJECT_ParamRoute, SPA_PARAM_Route, SPA_PARAM_ROUTE_index,
                                   SPA_POD_Int(port->index), SPA_PARAM_ROUTE_direction, SPA_POD_Id(port->direction),
                                   SPA_PARAM_ROUTE_device, SPA_POD_Int(port->device), SPA_PARAM_ROUTE_save,
                                   SPA_POD_Bool(true));
        pod = spa_pod_builder_deref(&builder, 0);
        if (pod != NULL) result = pw_device_set_param((struct pw_device *)device->proxy, SPA_PARAM_Route, 0, pod);
    }
    pw_thread_loop_unlock(self->loop);
    return result;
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

int dxpw_set_default(const char *name, int source)
{
    dxpw *self = &dxpw_global;
    char escaped[DXPW_TEXT * 2];
    char value[DXPW_TEXT * 2 + 24];
    const char *key = source ? "default.audio.source" : "default.audio.sink";
    int result;

    if (name == NULL) return -1;
    if (lock_loop(self) < 0) return -1;
    if (self->metadata == NULL) {
        pw_thread_loop_unlock(self->loop);
        return -1;
    }
    escape(escaped, sizeof(escaped), name);
    snprintf(value, sizeof(value), "{\"name\":\"%s\"}", escaped);
    result = pw_metadata_set_property(self->metadata, 0, key, "Spa:String:JSON", value);
    pw_thread_loop_unlock(self->loop);
    return result < 0 ? -1 : 0;
}

int dxpw_reconcile(void)
{
    dxpw *self = &dxpw_global;
    uint32_t node_ids[1] = {SPA_PARAM_Props};
    uint32_t device_ids[2] = {SPA_PARAM_Profile, SPA_PARAM_Route};
    uint32_t device_params[4] = {SPA_PARAM_Profile, SPA_PARAM_Route, SPA_PARAM_EnumProfile, SPA_PARAM_EnumRoute};
    uint32_t slot;

    if (lock_loop(self) < 0) return -1;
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
    /* The loop is already held; this is the safe place to retry a dead meter. */
    dxpw_levels_retarget(self);
    pw_thread_loop_unlock(self->loop);
    return 0;
}

const char *dxpw_error(void) { return dxpw_global.error; }
