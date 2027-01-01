#define _GNU_SOURCE

#include "dominux_shim_internal.h"

int dx_set_nonblock(int fd)
{
    int flags;
    int rc;

    flags = fcntl(fd, F_GETFL);
    if (flags < 0) return -1;
    do {
        rc = fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    } while (rc < 0 && errno == EINTR);
    return rc;
}
