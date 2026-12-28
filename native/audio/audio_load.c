#define _POSIX_C_SOURCE 200809L

#include "audio_internal.h"

#include <dlfcn.h>
#include <stdio.h>

void *dxa_dl_open(const char *const *candidates, char *err, size_t errcap)
{
    if (candidates == NULL) return NULL;
    for (const char *const *name = candidates; *name != NULL; name++) {
        void *handle = dlopen(*name, RTLD_NOW | RTLD_LOCAL);
        if (handle != NULL) return handle;
    }
    if (err != NULL && errcap > 0) {
        const char *first = candidates[0] != NULL ? candidates[0] : "library";
        snprintf(err, errcap, "%s not available", first);
    }
    return NULL;
}

int dxa_dl_bind(void *handle, const char *name, void **target)
{
    if (handle == NULL || name == NULL || target == NULL) return DXA_ERR;
    *target = dlsym(handle, name);
    return *target == NULL ? DXA_ERR : DXA_OK;
}

void dxa_dl_close(void *handle)
{
    if (handle != NULL) dlclose(handle);
}
