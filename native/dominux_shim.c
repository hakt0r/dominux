#define _GNU_SOURCE

#include "dominux_shim.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <sys/shm.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/un.h>
#include <unistd.h>

/* Linux SCM_MAX_FD; larger control messages are rejected by the kernel. */
#define DX_SCM_MAX_FD 253

void *dx_alloc(size_t bytes)
{
    return calloc(1, bytes == 0 ? 1 : bytes);
}

void dx_free(void *ptr)
{
    free(ptr);
}

void *dx_mmap(size_t length, int prot, int flags, int fd, long offset)
{
    void *mapped = mmap(NULL, length, prot, flags, fd, (off_t)offset);
    return mapped == MAP_FAILED ? NULL : mapped;
}

int dx_munmap(void *ptr, size_t length) { return munmap(ptr, length); }

int dx_poke_ptr(void *base, size_t offset, void *value)
{
    if (base == NULL || value == NULL) {
        errno = EINVAL;
        return -1;
    }
    memcpy((char *)base + offset, &value, sizeof(value));
    return 0;
}

void *dx_peek_ptr(const void *base, size_t offset)
{
    void *value;

    if (base == NULL) {
        errno = EINVAL;
        return NULL;
    }
    memcpy(&value, (const char *)base + offset, sizeof(value));
    return value;
}

int dx_open(const char *path, int flags, int mode)
{
    return open(path, flags, (mode_t)mode);
}

int dx_close(int fd) { return close(fd); }

long dx_read(int fd, void *buf, size_t count)
{
    ssize_t got;

    do {
        got = read(fd, buf, count);
    } while (got < 0 && errno == EINTR);
    return (long)got;
}

long dx_write(int fd, const void *buf, size_t count)
{
    ssize_t sent;

    do {
        sent = write(fd, buf, count);
    } while (sent < 0 && errno == EINTR);
    return (long)sent;
}

int dx_ioctl(int fd, unsigned long request, void *arg)
{
    return ioctl(fd, request, arg);
}

int dx_open_card(const char *path) { return open(path, O_RDWR | O_CLOEXEC); }

int dx_socket_unix(void)
{
    return socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
}

int dx_bind_unix(int fd, const char *path, int mode)
{
    struct sockaddr_un addr;
    size_t len;

    if (path == NULL || path[0] == '\0') {
        errno = EINVAL;
        return -1;
    }
    len = strlen(path);
    if (len >= sizeof(addr.sun_path)) {
        errno = ENAMETOOLONG;
        return -1;
    }
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    memcpy(addr.sun_path, path, len + 1);
    unlink(path);
    if (bind(fd, (struct sockaddr *)&addr,
             (socklen_t)(offsetof(struct sockaddr_un, sun_path) + len + 1)) < 0)
        return -1;
    return chmod(path, (mode_t)mode);
}

int dx_socket_tcp(void)
{
    int fd;
    int on = 1;

    fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    if (fd < 0)
        return -1;
    if (setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &on, sizeof(on)) < 0) {
        int saved = errno;

        close(fd);
        errno = saved;
        return -1;
    }
    return fd;
}

int dx_bind_tcp(int fd, int port)
{
    struct sockaddr_in addr;

    if (port < 0 || port > 65535) {
        errno = EINVAL;
        return -1;
    }
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_ANY);
    addr.sin_port = htons((uint16_t)port);
    return bind(fd, (struct sockaddr *)&addr, sizeof(addr));
}

int dx_set_nodelay(int fd)
{
    int on = 1;

    return setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof(on));
}

int dx_peer_addr(int fd, char *out, unsigned long len)
{
    struct sockaddr_storage addr;
    socklen_t size = sizeof(addr);

    if (out == NULL || len == 0) {
        errno = EINVAL;
        return -1;
    }
    out[0] = '\0';
    if (getpeername(fd, (struct sockaddr *)&addr, &size) < 0)
        return -1;
    if (addr.ss_family == AF_INET) {
        const struct sockaddr_in *in = (const struct sockaddr_in *)&addr;

        if (inet_ntop(AF_INET, &in->sin_addr, out, (socklen_t)len) == NULL)
            return -1;
        return 4;
    }
    if (addr.ss_family == AF_INET6) {
        const struct sockaddr_in6 *in6 = (const struct sockaddr_in6 *)&addr;

        if (inet_ntop(AF_INET6, &in6->sin6_addr, out, (socklen_t)len) == NULL)
            return -1;
        return 6;
    }
    return 0;
}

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
    if (fd < 0)
        return -1;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    memcpy(addr.sun_path, path, len + 1);
    do {
        rc = connect(fd, (struct sockaddr *)&addr,
                     (socklen_t)(offsetof(struct sockaddr_un, sun_path) + len + 1));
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
    if (flags < 0)
        return -1;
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
        if (control == NULL)
            return -1;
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

    for (cmsg = CMSG_FIRSTHDR(&msg); cmsg != NULL;
         cmsg = CMSG_NXTHDR(&msg, cmsg)) {
        size_t bytes;
        size_t count_fds;

        if (cmsg->cmsg_level != SOL_SOCKET || cmsg->cmsg_type != SCM_RIGHTS)
            continue;
        if (cmsg->cmsg_len < CMSG_LEN(0))
            continue;
        bytes = (size_t)cmsg->cmsg_len - CMSG_LEN(0);
        count_fds = bytes / sizeof(int);
        if (count_fds > (size_t)max_fds - received)
            count_fds = (size_t)max_fds - received;
        memcpy(fds + received, CMSG_DATA(cmsg), count_fds * sizeof(int));
        received += count_fds;
    }

    dx_free(control);
    return (long)got;
}

long dx_send_fds(int fd, const void *buf, size_t count, const int *fds,
                 int fd_count)
{
    struct msghdr msg;
    struct iovec iov;
    struct cmsghdr *cmsg;
    char *control = NULL;
    ssize_t sent;

    if (fd_count < 0 || (fd_count > 0 && fds == NULL) ||
        fd_count > DX_SCM_MAX_FD) {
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
        if (control == NULL)
            return -1;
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
    do {
        rc = poll((struct pollfd *)fds, (nfds_t)nfds, timeout_ms);
    } while (rc < 0 && errno == EINTR);
    return rc;
}

void *dx_shmat(int shmid)
{
    void *addr = shmat(shmid, NULL, 0);
    if (addr == (void *)-1)
        return NULL;
    return addr;
}

void *dx_shmat_flags(int shmid, int flags)
{
    void *addr = shmat(shmid, NULL, flags);
    if (addr == (void *)-1)
        return NULL;
    return addr;
}

int dx_shmdt(void *ptr) { return shmdt(ptr); }

long dx_shm_size(int shmid)
{
    struct shmid_ds info;

    if (shmctl(shmid, IPC_STAT, &info) < 0)
        return -1;
    return (long)info.shm_segsz;
}

int dx_shm_new(long size)
{
    return shmget(IPC_PRIVATE, (size_t)size, IPC_CREAT | 0600);
}

int dx_shm_free(int shmid) { return shmctl(shmid, IPC_RMID, NULL); }

void *dx_ptr_offset(void *ptr, size_t offset)
{
    if (ptr == NULL)
        return NULL;
    return (char *)ptr + offset;
}

long dx_fd_size(int fd)
{
    struct stat info;

    if (fstat(fd, &info) < 0)
        return -1;
    return (long)info.st_size;
}

int dx_memfd_create(const char *name, long size)
{
    int fd = memfd_create(name == NULL ? "dominux-shm" : name, MFD_CLOEXEC);
    int saved;

    if (fd < 0)
        return -1;
    if (size <= 0 || ftruncate(fd, (off_t)size) == 0)
        return fd;
    saved = errno;
    close(fd);
    errno = saved;
    return -1;
}

int dx_getpid(void) { return (int)getpid(); }

int dx_errno(void) { return errno; }

const char *dx_strerror(int err) { return strerror(err); }
