#define _GNU_SOURCE

#include "dominux_shim_internal.h"

int dx_socket_unix(void) { return socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0); }

static int bind_unix_path(int fd, const char *path, int mode)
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
    if (bind(fd, (struct sockaddr *)&addr, (socklen_t)(offsetof(struct sockaddr_un, sun_path) + len + 1)) < 0)
        return -1;
    return chmod(path, (mode_t)mode);
}

int dx_bind_unix(int fd, const char *path, int mode) { return bind_unix_path(fd, path, mode); }

int dx_socket_dgram_unix(void) { return socket(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0); }

int dx_bind_dgram_unix(int fd, const char *path, int mode) { return bind_unix_path(fd, path, mode); }

long dx_send_dgram_unix(int fd, const char *path, const void *buf, long count)
{
    struct sockaddr_un addr;
    size_t len;
    ssize_t sent;

    if (fd < 0 || path == NULL || path[0] == '\0' || count < 0 || (count > 0 && buf == NULL)) {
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
    do {
        sent = sendto(fd, buf, (size_t)count, MSG_NOSIGNAL, (struct sockaddr *)&addr,
                      (socklen_t)(offsetof(struct sockaddr_un, sun_path) + len + 1));
    } while (sent < 0 && errno == EINTR);
    return (long)sent;
}

int dx_socket_tcp(void)
{
    int fd;
    int on = 1;

    fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    if (fd < 0) return -1;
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

static int dx_bind_fail(int code)
{
    if (code == 0) code = EINVAL;
    errno = code;
    return -code;
}

static int dx_bind_sockaddr(const char *host, int port, struct sockaddr_storage *storage, socklen_t *length)
{
    char clean[INET6_ADDRSTRLEN];
    size_t size;
    struct sockaddr_in addr4;
    struct sockaddr_in6 addr6;

    memset(storage, 0, sizeof(*storage));
    if (strcmp(host, "localhost") == 0) {
        memset(&addr4, 0, sizeof(addr4));
        addr4.sin_family = AF_INET;
        addr4.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        addr4.sin_port = htons((uint16_t)port);
        memcpy(storage, &addr4, sizeof(addr4));
        *length = sizeof(addr4);
        return 0;
    }
    size = strlen(host);
    if (size >= 2 && host[0] == '[' && host[size - 1] == ']') {
        if (size - 2 >= sizeof(clean)) return -EINVAL;
        memcpy(clean, host + 1, size - 2);
        clean[size - 2] = '\0';
        host = clean;
    }
    memset(&addr4, 0, sizeof(addr4));
    if (inet_pton(AF_INET, host, &addr4.sin_addr) == 1) {
        addr4.sin_family = AF_INET;
        addr4.sin_port = htons((uint16_t)port);
        memcpy(storage, &addr4, sizeof(addr4));
        *length = sizeof(addr4);
        return 0;
    }
    memset(&addr6, 0, sizeof(addr6));
    if (inet_pton(AF_INET6, host, &addr6.sin6_addr) == 1) {
        addr6.sin6_family = AF_INET6;
        addr6.sin6_port = htons((uint16_t)port);
        memcpy(storage, &addr6, sizeof(addr6));
        *length = sizeof(addr6);
        return 0;
    }
    return -EAFNOSUPPORT;
}

int dx_bind_tcp_host(int fd, const char *host, int port)
{
    struct sockaddr_storage storage;
    socklen_t length = 0;
    int resolved;

    if (fd < 0 || host == NULL || host[0] == '\0' || port < 0 || port > 65535) return dx_bind_fail(EINVAL);
    resolved = dx_bind_sockaddr(host, port, &storage, &length);
    if (resolved < 0) return dx_bind_fail(-resolved);
    if (bind(fd, (struct sockaddr *)&storage, length) < 0) return dx_bind_fail(errno);
    return 0;
}

int dx_set_nodelay(int fd)
{
    int on = 1;

    return setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof(on));
}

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

int dx_peer_addr(int fd, char *out, unsigned long len)
{
    struct sockaddr_storage addr;
    socklen_t size = sizeof(addr);

    if (out == NULL || len == 0) {
        errno = EINVAL;
        return -1;
    }
    out[0] = '\0';
    if (getpeername(fd, (struct sockaddr *)&addr, &size) < 0) return -1;
    if (addr.ss_family == AF_INET) {
        const struct sockaddr_in *in = (const struct sockaddr_in *)&addr;
        if (inet_ntop(AF_INET, &in->sin_addr, out, (socklen_t)len) == NULL) return -1;
        return 4;
    }
    if (addr.ss_family == AF_INET6) {
        const struct sockaddr_in6 *in6 = (const struct sockaddr_in6 *)&addr;
        if (inet_ntop(AF_INET6, &in6->sin6_addr, out, (socklen_t)len) == NULL) return -1;
        return 6;
    }
    return 0;
}
