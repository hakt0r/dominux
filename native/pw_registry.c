#include "pw.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <pipewire/keys.h>
#include <spa/param/param.h>
#include <spa/utils/dict.h>

static void on_global(void *data, uint32_t id, uint32_t permissions, const char *type, uint32_t version,
                      const struct spa_dict *props);
static void on_global_remove(void *data, uint32_t id);
static const struct pw_registry_events REGISTRY_EVENTS = {
    PW_VERSION_REGISTRY_EVENTS,
    .global = on_global,
    .global_remove = on_global_remove,
};
static void on_node_info(void *data, const struct pw_node_info *info);
static const struct pw_node_events NODE_EVENTS = {
    PW_VERSION_NODE_EVENTS,
    .info = on_node_info,
    .param = dxpw_node_param,
};
static void on_device_info(void *data, const struct pw_device_info *info);
static const struct pw_device_events DEVICE_EVENTS = {
    PW_VERSION_DEVICE_EVENTS,
    .info = on_device_info,
    .param = dxpw_device_param,
};
static int on_metadata_property(void *data, uint32_t subject, const char *key, const char *type, const char *value);
static const struct pw_metadata_events METADATA_EVENTS = {
    PW_VERSION_METADATA_EVENTS,
    .property = on_metadata_property,
};

static int audio_class(const char *klass)
{
    return klass != NULL && (strncmp(klass, "Audio/", 6) == 0 || strstr(klass, "/Audio") != NULL);
}

/* The level meters are capture streams of our own; they must never show up as
   app streams in the menu. */
static int own_stream(const struct spa_dict *props)
{
    const char *name = spa_dict_lookup(props, PW_KEY_NODE_NAME);

    return name != NULL && strncmp(name, DXPW_LEVEL_PREFIX, sizeof(DXPW_LEVEL_PREFIX) - 1) == 0;
}

static int find_slot(dxpw *self, uint32_t id)
{
    uint32_t index;

    for (index = 0; index < DXPW_MAX_NODES; index++) {
        if (self->nodes[index] != NULL && self->nodes[index]->id == id) return (int)index;
    }
    return -1;
}

static int find_device_slot(dxpw *self, uint32_t id)
{
    uint32_t index;

    for (index = 0; index < DXPW_MAX_DEVICES; index++) {
        if (self->devices[index] != NULL && self->devices[index]->id == id) return (int)index;
    }
    return -1;
}

dxpw_node *dxpw_node_of(dxpw *self, uint32_t id)
{
    int slot = find_slot(self, id);

    return slot < 0 ? NULL : self->nodes[slot];
}

dxpw_device *dxpw_device_of(dxpw *self, uint32_t id)
{
    int slot = find_device_slot(self, id);

    return slot < 0 ? NULL : self->devices[slot];
}

static void bind_node(dxpw *self, uint32_t id, const struct spa_dict *props)
{
    const char *klass = spa_dict_lookup(props, PW_KEY_MEDIA_CLASS);
    dxpw_node *node;
    uint32_t slot;
    uint32_t ids[1] = {SPA_PARAM_Props};

    if (!audio_class(klass) || own_stream(props) || find_slot(self, id) >= 0) return;
    for (slot = 0; slot < DXPW_MAX_NODES; slot++) {
        if (self->nodes[slot] == NULL) break;
    }
    if (slot >= DXPW_MAX_NODES) return;
    node = calloc(1, sizeof(*node));
    if (node == NULL) return;
    node->owner = self;
    node->id = id;
    node->volume = 1.0f;
    node->channels = 2;
    node->proxy = pw_registry_bind(self->registry, id, PW_TYPE_INTERFACE_Node, PW_VERSION_NODE, 0);
    if (node->proxy == NULL) {
        free(node);
        return;
    }
    self->nodes[slot] = node;
    pw_node_add_listener((struct pw_node *)node->proxy, &node->listener, &NODE_EVENTS, node);
    pw_node_subscribe_params((struct pw_node *)node->proxy, ids, 1);
    pw_node_enum_params((struct pw_node *)node->proxy, 0, SPA_PARAM_Props, 0, -1, NULL);
}

static void bind_device(dxpw *self, uint32_t id, const struct spa_dict *props)
{
    const char *klass = spa_dict_lookup(props, PW_KEY_MEDIA_CLASS);
    dxpw_device *device;
    uint32_t slot;
    uint32_t ids[2] = {SPA_PARAM_Profile, SPA_PARAM_Route};

    if (klass == NULL || strncmp(klass, "Audio/Device", 12) != 0) return;
    if (find_device_slot(self, id) >= 0) return;
    for (slot = 0; slot < DXPW_MAX_DEVICES; slot++) {
        if (self->devices[slot] == NULL) break;
    }
    if (slot >= DXPW_MAX_DEVICES) return;
    device = calloc(1, sizeof(*device));
    if (device == NULL) return;
    device->owner = self;
    device->id = id;
    device->profile = -1;
    device->proxy = pw_registry_bind(self->registry, id, PW_TYPE_INTERFACE_Device, PW_VERSION_DEVICE, 0);
    if (device->proxy == NULL) {
        free(device);
        return;
    }
    self->devices[slot] = device;
    pw_device_add_listener((struct pw_device *)device->proxy, &device->listener, &DEVICE_EVENTS, device);
    pw_device_subscribe_params((struct pw_device *)device->proxy, ids, 2);
    pw_device_enum_params((struct pw_device *)device->proxy, 0, SPA_PARAM_EnumProfile, 0, -1, NULL);
    pw_device_enum_params((struct pw_device *)device->proxy, 0, SPA_PARAM_Profile, 0, -1, NULL);
    pw_device_enum_params((struct pw_device *)device->proxy, 0, SPA_PARAM_EnumRoute, 0, -1, NULL);
    pw_device_enum_params((struct pw_device *)device->proxy, 0, SPA_PARAM_Route, 0, -1, NULL);
}

static void bind_metadata(dxpw *self, uint32_t id, const struct spa_dict *props)
{
    const char *name = spa_dict_lookup(props, PW_KEY_METADATA_NAME);

    if (name == NULL || strcmp(name, "default") != 0 || self->metadata != NULL) return;
    self->metadata = pw_registry_bind(self->registry, id, PW_TYPE_INTERFACE_Metadata, PW_VERSION_METADATA, 0);
    if (self->metadata == NULL) return;
    self->metadata_id = id;
    pw_metadata_add_listener(self->metadata, &self->metadata_listener, &METADATA_EVENTS, self);
}

static void on_global(void *data, uint32_t id, uint32_t permissions, const char *type, uint32_t version,
                      const struct spa_dict *props)
{
    dxpw *self = data;

    (void)permissions;
    (void)version;
    if (type == NULL || props == NULL) return;
    pthread_mutex_lock(&self->lock);
    if (strcmp(type, PW_TYPE_INTERFACE_Node) == 0)
        bind_node(self, id, props);
    else if (strcmp(type, PW_TYPE_INTERFACE_Device) == 0)
        bind_device(self, id, props);
    else if (strcmp(type, PW_TYPE_INTERFACE_Metadata) == 0)
        bind_metadata(self, id, props);
    pthread_mutex_unlock(&self->lock);
}

static void forget_node(dxpw *self, int slot)
{
    dxpw_node *node = self->nodes[slot];
    spa_hook_remove(&node->listener);
    pw_proxy_destroy(node->proxy);
    self->nodes[slot] = NULL;
    free(node);
}

static void forget_device(dxpw *self, int slot)
{
    dxpw_device *device = self->devices[slot];
    spa_hook_remove(&device->listener);
    pw_proxy_destroy(device->proxy);
    self->devices[slot] = NULL;
    free(device);
}

static void on_global_remove(void *data, uint32_t id)
{
    dxpw *self = data;
    int slot;
    int device_slot;

    pthread_mutex_lock(&self->lock);
    slot = find_slot(self, id);
    device_slot = find_device_slot(self, id);
    if (slot >= 0) forget_node(self, slot);
    if (device_slot >= 0) forget_device(self, device_slot);
    if (self->metadata_id == id) self->metadata = NULL;
    if (slot >= 0 || device_slot >= 0) dxpw_dirty(self);
    pthread_mutex_unlock(&self->lock);
}

static void copy_optional(char *dest, const struct spa_dict *props, const char *key)
{
    const char *value = spa_dict_lookup(props, key);

    if (value != NULL) dxpw_text(dest, value);
}

static void on_node_info(void *data, const struct pw_node_info *info)
{
    dxpw_node *node = data;

    dxpw *self = node->owner;
    const char *device;
    pthread_mutex_lock(&self->lock);
    node->state = info->state;
    if (info->props != NULL) {
        copy_optional(node->name, info->props, PW_KEY_NODE_NAME);
        copy_optional(node->description, info->props, PW_KEY_NODE_DESCRIPTION);
        if (node->description[0] == '\0') copy_optional(node->description, info->props, PW_KEY_NODE_NICK);
        copy_optional(node->klass, info->props, PW_KEY_MEDIA_CLASS);
        copy_optional(node->app, info->props, PW_KEY_APP_NAME);
        if (node->app[0] == '\0') copy_optional(node->app, info->props, PW_KEY_APP_PROCESS_BINARY);
        copy_optional(node->media, info->props, PW_KEY_MEDIA_NAME);
        device = spa_dict_lookup(info->props, "device.id");
        if (device != NULL) node->device = (uint32_t)strtoul(device, NULL, 10);
    }
    dxpw_dirty(self);
    pthread_mutex_unlock(&self->lock);
}

static void on_device_info(void *data, const struct pw_device_info *info)
{
    dxpw_device *device = data;

    dxpw *self = device->owner;
    pthread_mutex_lock(&self->lock);
    if (info->props != NULL) {
        copy_optional(device->name, info->props, PW_KEY_DEVICE_NAME);
        copy_optional(device->description, info->props, PW_KEY_DEVICE_DESCRIPTION);
        if (device->description[0] == '\0') copy_optional(device->description, info->props, PW_KEY_DEVICE_NICK);
        copy_optional(device->klass, info->props, PW_KEY_MEDIA_CLASS);
        copy_optional(device->form_factor, info->props, "device.form-factor");
        if (device->form_factor[0] == '\0') copy_optional(device->form_factor, info->props, "device.icon-name");
    }
    dxpw_dirty(self);
    pthread_mutex_unlock(&self->lock);
}

static void metadata_name(char *dest, const char *value)
{
    const char *key;
    const char *end;

    dest[0] = '\0';
    if (value == NULL) return;
    key = strstr(value, "\"name\"");
    if (key == NULL) return;
    key = strchr(key, ':');
    if (key == NULL) return;
    key = strchr(key, '"');
    if (key == NULL) return;
    key += 1;
    end = strchr(key, '"');
    if (end == NULL) return;
    snprintf(dest, DXPW_TEXT, "%.*s", (int)(end - key), key);
}

static int on_metadata_property(void *data, uint32_t subject, const char *key, const char *type, const char *value)
{
    dxpw *self = data;

    (void)subject;
    (void)type;
    if (key == NULL) return 0;
    pthread_mutex_lock(&self->lock);
    if (strcmp(key, "default.audio.sink") == 0)
        metadata_name(self->default_sink, value);
    else if (strcmp(key, "default.audio.source") == 0)
        metadata_name(self->default_source, value);
    dxpw_dirty(self);
    /* Retargeting creates/destroys streams; defer it instead of doing that
       inside a PipeWire callback. The next levels read or reconcile runs it. */
    self->levels_dirty = 1;
    pthread_mutex_unlock(&self->lock);
    return 0;
}

void dxpw_registry_attach(dxpw *self)
{
    self->registry = pw_core_get_registry(self->core, PW_VERSION_REGISTRY, 0);
    if (self->registry == NULL) return;
    pw_registry_add_listener(self->registry, &self->registry_listener, &REGISTRY_EVENTS, self);
}
