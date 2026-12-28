#include "pw.h"

#include <dlfcn.h>
#include <stdio.h>

dxpw_pw_api dxpw_pw;
static const char *CANDIDATES[] = {
    "libpipewire-0.3.so.0",
    "libpipewire-0.3.so",
    NULL,
};

static int bind_symbol(void *handle, const char *name, void **target)
{
    *target = dlsym(handle, name);
    return *target == NULL ? -1 : 0;
}

static int bind_api(void *handle, dxpw_pw_api *api)
{
    if (bind_symbol(handle, "pw_init", (void **)&api->init) < 0) return -1;
    if (bind_symbol(handle, "pw_thread_loop_new", (void **)&api->thread_loop_new) < 0) return -1;
    if (bind_symbol(handle, "pw_thread_loop_destroy", (void **)&api->thread_loop_destroy) < 0) return -1;
    if (bind_symbol(handle, "pw_thread_loop_get_loop", (void **)&api->thread_loop_get_loop) < 0) return -1;
    if (bind_symbol(handle, "pw_thread_loop_start", (void **)&api->thread_loop_start) < 0) return -1;
    if (bind_symbol(handle, "pw_thread_loop_stop", (void **)&api->thread_loop_stop) < 0) return -1;
    if (bind_symbol(handle, "pw_thread_loop_lock", (void **)&api->thread_loop_lock) < 0) return -1;
    if (bind_symbol(handle, "pw_thread_loop_unlock", (void **)&api->thread_loop_unlock) < 0) return -1;
    if (bind_symbol(handle, "pw_thread_loop_timed_wait", (void **)&api->thread_loop_timed_wait) < 0) return -1;
    if (bind_symbol(handle, "pw_thread_loop_signal", (void **)&api->thread_loop_signal) < 0) return -1;
    if (bind_symbol(handle, "pw_context_new", (void **)&api->context_new) < 0) return -1;
    if (bind_symbol(handle, "pw_context_destroy", (void **)&api->context_destroy) < 0) return -1;
    if (bind_symbol(handle, "pw_context_connect", (void **)&api->context_connect) < 0) return -1;
    if (bind_symbol(handle, "pw_proxy_destroy", (void **)&api->proxy_destroy) < 0) return -1;
    return 0;
}

/* Capturing levels needs the stream API; an older PipeWire without it keeps the
   audio provider working and just leaves the graph empty. */
static void bind_stream_api(void *handle, dxpw_pw_api *api)
{
    if (bind_symbol(handle, "pw_properties_new_dict", (void **)&api->properties_new_dict) < 0) return;
    if (bind_symbol(handle, "pw_stream_new", (void **)&api->stream_new) < 0) return;
    if (bind_symbol(handle, "pw_stream_add_listener", (void **)&api->stream_add_listener) < 0) return;
    if (bind_symbol(handle, "pw_stream_connect", (void **)&api->stream_connect) < 0) return;
    if (bind_symbol(handle, "pw_stream_destroy", (void **)&api->stream_destroy) < 0) return;
    if (bind_symbol(handle, "pw_stream_dequeue_buffer", (void **)&api->stream_dequeue_buffer) < 0) return;
    if (bind_symbol(handle, "pw_stream_queue_buffer", (void **)&api->stream_queue_buffer) < 0) return;
    api->streams = 1;
}

int dxpw_pw_load(void)
{
    const char **name;

    if (dxpw_pw.handle != NULL) return 0;
    for (name = CANDIDATES; *name != NULL; name++) {
        dxpw_pw_api loaded = {0};
        void *handle = dlopen(*name, RTLD_NOW | RTLD_LOCAL);
        if (handle == NULL) continue;
        if (bind_api(handle, &loaded) < 0) {
            dlclose(handle);
            snprintf(dxpw_global.error, DXPW_TEXT, "libpipewire-0.3 is missing symbols");
            return -1;
        }
        loaded.handle = handle;
        bind_stream_api(handle, &loaded);
        dxpw_pw = loaded;
        return 0;
    }
    snprintf(dxpw_global.error, DXPW_TEXT, "libpipewire-0.3.so.0 not found");
    return -1;
}
