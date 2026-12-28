#define _GNU_SOURCE

#include "dominux_shim_internal.h"

int dx_listen(int fd, int backlog)
{
    int rc;

    do {
        rc = listen(fd, backlog);
    } while (rc < 0 && errno == EINTR);
    return rc;
}

int dx_accept(int fd)
{
    int rc;

    do {
        rc = accept4(fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
    } while (rc < 0 && errno == EINTR);
    return rc;
}

int dx_connect_unix(const char *path)
{
    struct sockaddr_un addr;
    size_t len;
    int fd;
    int rc;

    if (path == NULL || path[0] == '\0') {
        errno = EINVAL;
        return -1;
    }
    len = strlen(path);
    if (len >= sizeof(addr.sun_path)) {
        errno = ENAMETOOLONG;
        return -1;
    }
    fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    memcpy(addr.sun_path, path, len + 1);
    do {
        rc = connect(fd, (struct sockaddr *)&addr, (socklen_t)(offsetof(struct sockaddr_un, sun_path) + len + 1));
    } while (rc < 0 && errno == EINTR);
    if (rc < 0) {
        int saved = errno;
        close(fd);
        errno = saved;
        return -1;
    }
    return fd;
}

int dx_set_timeout(int fd, int milliseconds)
{
    struct timeval limit;

    if (milliseconds < 0) {
        errno = EINVAL;
        return -1;
    }
    limit.tv_sec = milliseconds / 1000;
    limit.tv_usec = (milliseconds % 1000) * 1000;
    return setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof(limit));
}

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

long dx_recv(int fd, void *buf, size_t count)
{
    ssize_t got;

    do {
        got = recv(fd, buf, count, 0);
    } while (got < 0 && errno == EINTR);
    return (long)got;
}

long dx_send(int fd, const void *buf, size_t count)
{
    ssize_t sent;

    do {
        sent = send(fd, buf, count, MSG_NOSIGNAL);
    } while (sent < 0 && errno == EINTR);
    return (long)sent;
}

long dx_recv_fds(int fd, void *buf, size_t count, int *fds, int max_fds)
{
    struct msghdr msg;
    struct iovec iov;
    struct cmsghdr *cmsg;
    char *control = NULL;
    size_t space = 0;
    size_t received = 0;
    ssize_t got;
    int i;

    if (max_fds < 0 || (max_fds > 0 && fds == NULL)) {
        errno = EINVAL;
        return -1;
    }
    if ((size_t)max_fds > (SIZE_MAX - CMSG_SPACE(0)) / sizeof(int)) {
        errno = EINVAL;
        return -1;
    }
    for (i = 0; i < max_fds; i++)
        fds[i] = -1;
    memset(&msg, 0, sizeof(msg));
    iov.iov_base = buf;
    iov.iov_len = count;
    msg.msg_iov = &iov;
    msg.msg_iovlen = 1;
    if (max_fds > 0) {
        space = CMSG_SPACE((size_t)max_fds * sizeof(int));
        control = dx_alloc(space);
        if (control == NULL) return -1;
        msg.msg_control = control;
        msg.msg_controllen = space;
    }
    do {
        got = recvmsg(fd, &msg, 0);
    } while (got < 0 && errno == EINTR);
    if (got < 0) {
        dx_free(control);
        return -1;
    }
    if ((msg.msg_flags & MSG_CTRUNC) != 0) {
        dx_free(control);
        errno = EMSGSIZE;
        return -1;
    }
    for (cmsg = CMSG_FIRSTHDR(&msg); cmsg != NULL; cmsg = CMSG_NXTHDR(&msg, cmsg)) {
        size_t bytes;
        size_t count_fds;
        if (cmsg->cmsg_level != SOL_SOCKET || cmsg->cmsg_type != SCM_RIGHTS) continue;
        if (cmsg->cmsg_len < CMSG_LEN(0)) continue;
        bytes = (size_t)cmsg->cmsg_len - CMSG_LEN(0);
        count_fds = bytes / sizeof(int);
        if (count_fds > (size_t)max_fds - received) count_fds = (size_t)max_fds - received;
        memcpy(fds + received, CMSG_DATA(cmsg), count_fds * sizeof(int));
        received += count_fds;
    }
    dx_free(control);
    return (long)got;
}

long dx_send_fds(int fd, const void *buf, size_t count, const int *fds, int fd_count)
{
    struct msghdr msg;
    struct iovec iov;
    struct cmsghdr *cmsg;
    char *control = NULL;
    ssize_t sent;

    if (fd_count < 0 || (fd_count > 0 && fds == NULL) || fd_count > DX_SCM_MAX_FD) {
        errno = EINVAL;
        return -1;
    }
    memset(&msg, 0, sizeof(msg));
    iov.iov_base = (void *)buf;
    iov.iov_len = count;
    msg.msg_iov = &iov;
    msg.msg_iovlen = 1;
    if (fd_count > 0) {
        size_t space = CMSG_SPACE((size_t)fd_count * sizeof(int));
        control = dx_alloc(space);
        if (control == NULL) return -1;
        msg.msg_control = control;
        msg.msg_controllen = space;
        cmsg = CMSG_FIRSTHDR(&msg);
        cmsg->cmsg_level = SOL_SOCKET;
        cmsg->cmsg_type = SCM_RIGHTS;
        cmsg->cmsg_len = CMSG_LEN((size_t)fd_count * sizeof(int));
        memcpy(CMSG_DATA(cmsg), fds, (size_t)fd_count * sizeof(int));
    }
    do {
        sent = sendmsg(fd, &msg, MSG_NOSIGNAL);
    } while (sent < 0 && errno == EINTR);
    dx_free(control);
    return (long)sent;
}

int dx_poll(void *fds, unsigned long nfds, int timeout_ms)
{
    int rc;

    if (fds == NULL && nfds != 0) {
        errno = EINVAL;
        return -1;
    }
    rc = poll((struct pollfd *)fds, (nfds_t)nfds, timeout_ms);
    if (rc < 0 && errno == EINTR) return -2;
    return rc;
}
