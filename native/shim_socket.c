#define _GNU_SOURCE

#include "dominux_shim_internal.h"

int dx_peer_cred(int fd, int *pid, unsigned int *uid, unsigned int *gid)
{
    struct ucred cred;
    socklen_t len = sizeof(cred);

    if (pid == NULL || uid == NULL || gid == NULL) {
        errno = EINVAL;
        return -1;
    }
    if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &cred, &len) < 0) return -1;
    *pid = (int)cred.pid;
    *uid = (unsigned int)cred.uid;
    *gid = (unsigned int)cred.gid;
    return 0;
}

