#include "pw.h"

#include <spa/param/param.h>
#include <spa/param/props.h>
#include <spa/pod/iter.h>

static const struct spa_pod_prop *prop_of(const struct spa_pod *param, uint32_t key)
{
    if (param == NULL || !spa_pod_is_object(param)) return NULL;
    if (SPA_POD_OBJECT_TYPE(param) != SPA_TYPE_OBJECT_Props) return NULL;
    return spa_pod_object_find_prop((const struct spa_pod_object *)param, NULL, key);
}

static void node_volume(const struct spa_pod *param, float *volume, uint32_t *channels)
{
    const struct spa_pod_prop *prop = prop_of(param, SPA_PROP_channelVolumes);
    uint32_t count = 0, size = 0, type = 0;
    const void *values;
    float scalar = 1.0f;

    if (prop != NULL) {
        values = spa_pod_get_array_full(&prop->value, &count, &size, &type);
        if (values != NULL && count > 0 && type == SPA_TYPE_Float && size == sizeof(float)) {
            *volume = ((const float *)values)[0];
            *channels = count;
            return;
        }
    }
    prop = prop_of(param, SPA_PROP_volume);
    if (prop != NULL && spa_pod_get_float(&prop->value, &scalar) == 0) *volume = scalar;
}

void dxpw_node_param(void *data, int seq, uint32_t id, uint32_t index, uint32_t next, const struct spa_pod *param)
{
    dxpw_node *node = data;

    dxpw *self = node->owner;
    const struct spa_pod_prop *prop;
    bool mute = false;
    (void)seq;
    (void)index;
    (void)next;
    if (id != SPA_PARAM_Props || param == NULL) return;
    pthread_mutex_lock(&self->lock);
    node_volume(param, &node->volume, &node->channels);
    prop = prop_of(param, SPA_PROP_mute);
    if (prop != NULL && spa_pod_get_bool(&prop->value, &mute) == 0) node->mute = mute ? 1 : 0;
    prop = prop_of(param, SPA_PROP_softMute);
    if (prop != NULL && spa_pod_get_bool(&prop->value, &mute) == 0) node->soft_mute = mute ? 1 : 0;
    dxpw_dirty(self);
    pthread_mutex_unlock(&self->lock);
}

static int32_t pod_index(const struct spa_pod *param, uint32_t key)
{
    const struct spa_pod_object *object = (const struct spa_pod_object *)param;
    const struct spa_pod_prop *prop = spa_pod_object_find_prop(object, NULL, key);
    int32_t index = -1;

    if (prop != NULL) spa_pod_get_int(&prop->value, &index);
    return index;
}

static dxpw_profile *profile_slot(dxpw_device *device, int32_t index)
{
    uint32_t position;

    for (position = 0; position < device->n_profiles; position++) {
        if (device->profiles[position].index == index) return &device->profiles[position];
    }
    if (device->n_profiles >= DXPW_MAX_PROFILES) return NULL;
    return &device->profiles[device->n_profiles++];
}

static dxpw_port *port_slot(dxpw_device *device, int32_t index)
{
    uint32_t position;

    for (position = 0; position < device->n_ports; position++) {
        if (device->ports[position].index == index) return &device->ports[position];
    }
    if (device->n_ports >= DXPW_MAX_PORTS) return NULL;
    return &device->ports[device->n_ports++];
}

static void fill_profile(dxpw_profile *profile, const struct spa_pod *param)
{
    const struct spa_pod_object *object = (const struct spa_pod_object *)param;
    const struct spa_pod_prop *prop;
    const char *text = NULL;
    uint32_t id = 0;

    profile->index = pod_index(param, SPA_PARAM_PROFILE_index);
    prop = spa_pod_object_find_prop(object, NULL, SPA_PARAM_PROFILE_name);
    if (prop != NULL && spa_pod_get_string(&prop->value, &text) == 0) dxpw_text(profile->name, text);
    prop = spa_pod_object_find_prop(object, NULL, SPA_PARAM_PROFILE_description);
    if (prop != NULL && spa_pod_get_string(&prop->value, &text) == 0) dxpw_text(profile->description, text);
    prop = spa_pod_object_find_prop(object, NULL, SPA_PARAM_PROFILE_available);
    if (prop != NULL && spa_pod_get_id(&prop->value, &id) == 0) profile->available = (int32_t)id;
}

static void mark_profile(dxpw_device *device, const struct spa_pod *param)
{
    if (!spa_pod_is_object(param) || SPA_POD_OBJECT_TYPE(param) != SPA_TYPE_OBJECT_ParamProfile) return;
    device->profile = pod_index(param, SPA_PARAM_PROFILE_index);
}

static void fill_port(dxpw_port *port, const struct spa_pod *param)
{
    const struct spa_pod_object *object = (const struct spa_pod_object *)param;
    const struct spa_pod_prop *prop;
    const char *text = NULL;
    uint32_t value = 0;

    port->index = pod_index(param, SPA_PARAM_ROUTE_index);
    prop = spa_pod_object_find_prop(object, NULL, SPA_PARAM_ROUTE_direction);
    if (prop != NULL && spa_pod_get_id(&prop->value, &value) == 0) port->direction = (int32_t)value;
    prop = spa_pod_object_find_prop(object, NULL, SPA_PARAM_ROUTE_device);
    if (prop != NULL) spa_pod_get_int(&prop->value, &port->device);
    prop = spa_pod_object_find_prop(object, NULL, SPA_PARAM_ROUTE_name);
    if (prop != NULL && spa_pod_get_string(&prop->value, &text) == 0) dxpw_text(port->name, text);
    prop = spa_pod_object_find_prop(object, NULL, SPA_PARAM_ROUTE_description);
    if (prop != NULL && spa_pod_get_string(&prop->value, &text) == 0) dxpw_text(port->description, text);
    prop = spa_pod_object_find_prop(object, NULL, SPA_PARAM_ROUTE_available);
    if (prop != NULL && spa_pod_get_id(&prop->value, &value) == 0) port->available = (int32_t)value;
}

static void mark_route(dxpw_device *device, const struct spa_pod *param)
{
    const struct spa_pod_prop *prop;
    int32_t index;
    int32_t direction = -1;
    uint32_t position;

    if (!spa_pod_is_object(param) || SPA_POD_OBJECT_TYPE(param) != SPA_TYPE_OBJECT_ParamRoute) return;
    index = pod_index(param, SPA_PARAM_ROUTE_index);
    prop = spa_pod_object_find_prop((const struct spa_pod_object *)param, NULL, SPA_PARAM_ROUTE_direction);
    if (prop != NULL) {
        uint32_t value = 0;
        if (spa_pod_get_id(&prop->value, &value) == 0) direction = (int32_t)value;
    }
    for (position = 0; position < device->n_ports; position++) {
        dxpw_port *port = &device->ports[position];
        if (direction >= 0 && port->direction != direction) continue;
        port->active = port->index == index;
    }
}

void dxpw_device_param(void *data, int seq, uint32_t id, uint32_t index, uint32_t next, const struct spa_pod *param)
{
    dxpw_device *device = data;

    dxpw *self = device->owner;
    dxpw_profile *profile;
    dxpw_port *port;
    (void)seq;
    (void)next;
    if (param == NULL) return;
    pthread_mutex_lock(&self->lock);
    /* Each Enum* run starts at index 0; dropping the old list keeps a profile
       switch from leaving stale routes in the menu. */
    if (index == 0 && id == SPA_PARAM_EnumProfile) device->n_profiles = 0;
    if (index == 0 && id == SPA_PARAM_EnumRoute) device->n_ports = 0;
    if (id == SPA_PARAM_EnumProfile && spa_pod_is_object(param)) {
        const int32_t key = pod_index(param, SPA_PARAM_PROFILE_index);
        profile = profile_slot(device, key);
        if (profile != NULL) fill_profile(profile, param);
    } else if (id == SPA_PARAM_Profile) {
        mark_profile(device, param);
        pw_device_enum_params((struct pw_device *)device->proxy, 0, SPA_PARAM_EnumProfile, 0, -1, NULL);
        pw_device_enum_params((struct pw_device *)device->proxy, 0, SPA_PARAM_EnumRoute, 0, -1, NULL);
    } else if (id == SPA_PARAM_EnumRoute && spa_pod_is_object(param)) {
        const int32_t key = pod_index(param, SPA_PARAM_ROUTE_index);
        port = port_slot(device, key);
        if (port != NULL) fill_port(port, param);
    } else if (id == SPA_PARAM_Route)
        mark_route(device, param);
    dxpw_dirty(self);
    pthread_mutex_unlock(&self->lock);
}
