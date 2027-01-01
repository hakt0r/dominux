#ifndef DOMINUX_PW_H
#define DOMINUX_PW_H
#include "dominux_export.h"

#include <pthread.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <pipewire/pipewire.h>
#include <pipewire/core.h>
#include <pipewire/device.h>
#include <pipewire/extensions/metadata.h>
#include <pipewire/node.h>
#include <pipewire/proxy.h>
#include <pipewire/stream.h>
#include <pipewire/thread-loop.h>

#define DXPW_TEXT 256
#define DXPW_MAX_NODES 128
#define DXPW_MAX_DEVICES 32
#define DXPW_MAX_PROFILES 24
#define DXPW_MAX_PORTS 24
#define DXPW_BUFFER (1024 * 1024)
#define DXPW_LEVEL_PREFIX "dominux-level"
#define DXPW_LEVEL_NAME_SINK DXPW_LEVEL_PREFIX "-sink"
#define DXPW_LEVEL_NAME_SOURCE DXPW_LEVEL_PREFIX "-source"
#define DXPW_LEVEL_CHANNELS 2
#define DXPW_LEVEL_VALUES (DXPW_LEVEL_CHANNELS * 2)
#define DXPW_LEVEL_RATE 48000
#define DXPW_LEVEL_RETRY_MS 1000
/* SPA availability is an Id enum: unknown, no, yes. Keep the wire value so the
   JS side owns the wording. */
#define DXPW_AVAILABLE_UNKNOWN 0
#define DXPW_AVAILABLE_NO 1
#define DXPW_AVAILABLE_YES 2

typedef struct {
    int32_t index;
    char name[DXPW_TEXT];
    char description[DXPW_TEXT];
    int32_t available;
} dxpw_profile;

typedef struct {
    int32_t index;
    int32_t direction;
    int32_t device;
    char name[DXPW_TEXT];
    char description[DXPW_TEXT];
    int32_t available;
    int active;
} dxpw_port;
typedef struct dxpw dxpw;

typedef struct dxpw_node {
    dxpw *owner;
    struct pw_proxy *proxy;
    struct spa_hook listener;
    uint32_t id;
    char name[DXPW_TEXT];
    char description[DXPW_TEXT];
    char klass[DXPW_TEXT];
    char app[DXPW_TEXT];
    char media[DXPW_TEXT];
    float volume;
    uint32_t channels;
    int mute;
    int soft_mute;
    int state;
    uint32_t device;
} dxpw_node;

typedef struct dxpw_level {
    dxpw *owner;
    struct pw_stream *stream;
    struct spa_hook listener;
    char target[DXPW_TEXT];
    uint32_t channels;
    int source;
    int dead;
    int synced;
} dxpw_level;

typedef struct dxpw_device {
    dxpw *owner;
    struct pw_proxy *proxy;
    struct spa_hook listener;
    uint32_t id;
    char name[DXPW_TEXT];
    char description[DXPW_TEXT];
    char klass[DXPW_TEXT];
    char form_factor[DXPW_TEXT];
    int32_t profile;
    dxpw_profile profiles[DXPW_MAX_PROFILES];
    uint32_t n_profiles;
    dxpw_port ports[DXPW_MAX_PORTS];
    uint32_t n_ports;
} dxpw_device;

struct dxpw {
    struct pw_thread_loop *loop;
    struct pw_context *context;
    struct pw_core *core;
    struct pw_registry *registry;
    struct pw_metadata *metadata;
    struct spa_hook core_listener;
    struct spa_hook registry_listener;
    struct spa_hook metadata_listener;
    pthread_mutex_t lock;
    dxpw_node *nodes[DXPW_MAX_NODES];
    dxpw_device *devices[DXPW_MAX_DEVICES];
    uint32_t metadata_id;
    uint32_t version;
    uint32_t seen;
    char default_sink[DXPW_TEXT];
    char default_source[DXPW_TEXT];
    dxpw_level sink_level;
    dxpw_level source_level;
    float level_sink[DXPW_LEVEL_CHANNELS];
    float level_source[DXPW_LEVEL_CHANNELS];
    uint32_t level_seq;
    uint32_t level_retry;
    int levels_dirty;
    char error[DXPW_TEXT];
    char buffer[DXPW_BUFFER];
    int open;
    int dead;
    int started;
    int synced;
    int wait_seq;
};

extern dxpw dxpw_global;

/* Only these PipeWire entry points are real symbols; the rest of the API is
   inline over the interface structs. Resolve them at runtime so loading
   libdominux.so does not require PipeWire to be installed. */
typedef struct {
    void *handle;
    void (*init)(int *, char ***);
    struct pw_thread_loop *(*thread_loop_new)(const char *, const struct spa_dict *);
    void (*thread_loop_destroy)(struct pw_thread_loop *);
    struct pw_loop *(*thread_loop_get_loop)(struct pw_thread_loop *);
    int (*thread_loop_start)(struct pw_thread_loop *);
    void (*thread_loop_stop)(struct pw_thread_loop *);
    void (*thread_loop_lock)(struct pw_thread_loop *);
    void (*thread_loop_unlock)(struct pw_thread_loop *);
    int (*thread_loop_timed_wait)(struct pw_thread_loop *, int);
    void (*thread_loop_signal)(struct pw_thread_loop *, bool);
    struct pw_context *(*context_new)(struct pw_loop *, struct pw_properties *, size_t);
    void (*context_destroy)(struct pw_context *);
    struct pw_core *(*context_connect)(struct pw_context *, struct pw_properties *, size_t);
    void (*proxy_destroy)(struct pw_proxy *);
    struct pw_properties *(*properties_new_dict)(const struct spa_dict *);
    struct pw_stream *(*stream_new)(struct pw_core *, const char *, struct pw_properties *);
    void (*stream_add_listener)(struct pw_stream *, struct spa_hook *, const struct pw_stream_events *, void *);
    int (*stream_connect)(struct pw_stream *, enum pw_direction, uint32_t, enum pw_stream_flags,
                          const struct spa_pod **, uint32_t);
    void (*stream_destroy)(struct pw_stream *);
    struct pw_buffer *(*stream_dequeue_buffer)(struct pw_stream *);
    int (*stream_queue_buffer)(struct pw_stream *, struct pw_buffer *);
    int streams;
} dxpw_pw_api;

extern dxpw_pw_api dxpw_pw;
int dxpw_pw_load(void);
#define pw_init dxpw_pw.init
#define pw_thread_loop_new dxpw_pw.thread_loop_new
#define pw_thread_loop_destroy dxpw_pw.thread_loop_destroy
#define pw_thread_loop_get_loop dxpw_pw.thread_loop_get_loop
#define pw_thread_loop_start dxpw_pw.thread_loop_start
#define pw_thread_loop_stop dxpw_pw.thread_loop_stop
#define pw_thread_loop_lock dxpw_pw.thread_loop_lock
#define pw_thread_loop_unlock dxpw_pw.thread_loop_unlock
#define pw_thread_loop_timed_wait dxpw_pw.thread_loop_timed_wait
#define pw_thread_loop_signal dxpw_pw.thread_loop_signal
#define pw_context_new dxpw_pw.context_new
#define pw_context_destroy dxpw_pw.context_destroy
#define pw_context_connect dxpw_pw.context_connect
#define pw_proxy_destroy dxpw_pw.proxy_destroy
#define pw_properties_new_dict dxpw_pw.properties_new_dict
#define pw_stream_new dxpw_pw.stream_new
#define pw_stream_add_listener dxpw_pw.stream_add_listener
#define pw_stream_connect dxpw_pw.stream_connect
#define pw_stream_destroy dxpw_pw.stream_destroy
#define pw_stream_dequeue_buffer dxpw_pw.stream_dequeue_buffer
#define pw_stream_queue_buffer dxpw_pw.stream_queue_buffer
DX_EXPORT int dxpw_open(void);
DX_EXPORT void dxpw_close(void);
DX_EXPORT void *dxpw_buffer(void);
DX_EXPORT int dxpw_snapshot(void);
DX_EXPORT int dxpw_reconcile(void);
DX_EXPORT const char *dxpw_error(void);
DX_EXPORT int dxpw_set_default(const char *name, int source);
DX_EXPORT int dxpw_set_volume(int id, int milli);
DX_EXPORT int dxpw_set_mute(int id, int mute);
DX_EXPORT int dxpw_set_profile(int id, int profile);
DX_EXPORT int dxpw_set_port(int id, int index);
/* Writes [sink_l, sink_r, source_l, source_r] as linear peak amplitudes in
   0..1 and returns 4; returns 0 and writes nothing before the first captured
   block or when the capacity is below 4. A retargeted, paused or errored stream
   publishes zeroes. */
DX_EXPORT int dxpw_levels(float *out, int capacity);
void dxpw_levels_init(dxpw *self);
void dxpw_levels_refresh(dxpw *self);
/* Retarget the meters; the PipeWire thread loop must already be locked. */
void dxpw_levels_retarget(dxpw *self);
void dxpw_levels_shutdown(dxpw *self);
void dxpw_dirty(dxpw *self);
void dxpw_text(char *dest, const char *value);
void dxpw_registry_attach(dxpw *self);
void dxpw_node_param(void *data, int seq, uint32_t id, uint32_t index, uint32_t next, const struct spa_pod *param);
void dxpw_device_param(void *data, int seq, uint32_t id, uint32_t index, uint32_t next, const struct spa_pod *param);
int dxpw_snapshot_json(dxpw *self, char *out, size_t size);
dxpw_node *dxpw_node_of(dxpw *self, uint32_t id);
dxpw_device *dxpw_device_of(dxpw *self, uint32_t id);
#endif
