#define _GNU_SOURCE

#include "dominux_shim.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <sys/shm.h>
#include <sys/wait.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <linux/futex.h>
#include <limits.h>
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

int dx_ioctl_val(int fd, unsigned long request, long value)
{
    return ioctl(fd, request, value);
}

int dx_open_card(const char *path) { return open(path, O_RDWR | O_CLOEXEC); }

int dx_socket_unix(void)
{
    return socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
}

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
    if (bind(fd, (struct sockaddr *)&addr,
             (socklen_t)(offsetof(struct sockaddr_un, sun_path) + len + 1)) < 0)
        return -1;
    return chmod(path, (mode_t)mode);
}

int dx_bind_unix(int fd, const char *path, int mode)
{
    return bind_unix_path(fd, path, mode);
}

int dx_socket_dgram_unix(void)
{
    return socket(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
}

int dx_bind_dgram_unix(int fd, const char *path, int mode)
{
    return bind_unix_path(fd, path, mode);
}

long dx_send_dgram_unix(int fd, const char *path, const void *buf, long count)
{
    struct sockaddr_un addr;
    size_t len;
    ssize_t sent;

    if (fd < 0 || path == NULL || path[0] == '\0' || count < 0 ||
        (count > 0 && buf == NULL)) {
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
        sent = sendto(fd, buf, (size_t)count, MSG_NOSIGNAL,
                      (struct sockaddr *)&addr,
                      (socklen_t)(offsetof(struct sockaddr_un, sun_path) + len + 1));
    } while (sent < 0 && errno == EINTR);
    return (long)sent;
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

static int dx_bind_fail(int code)
{
    if (code == 0)
        code = EINVAL;
    errno = code;
    return -code;
}

static int dx_bind_sockaddr(const char *host, int port,
                            struct sockaddr_storage *storage, socklen_t *length)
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
        if (size - 2 >= sizeof(clean))
            return -EINVAL;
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

    if (fd < 0 || host == NULL || host[0] == '\0' || port < 0 || port > 65535)
        return dx_bind_fail(EINVAL);
    resolved = dx_bind_sockaddr(host, port, &storage, &length);
    if (resolved < 0)
        return dx_bind_fail(-resolved);
    if (bind(fd, (struct sockaddr *)&storage, length) < 0)
        return dx_bind_fail(errno);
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
    if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &cred, &len) < 0)
        return -1;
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
    rc = poll((struct pollfd *)fds, (nfds_t)nfds, timeout_ms);
    if (rc < 0 && errno == EINTR)
        return -2;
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

int dx_dup(int fd) { return fcntl(fd, F_DUPFD_CLOEXEC, 0); }

int dx_dup3(int oldfd, int newfd)
{
    if (oldfd == newfd) {
        errno = EINVAL;
        return -1;
    }
    return dup3(oldfd, newfd, 0);
}

/* xshmfence shared-page protocol: 0 untriggered, 1 triggered, -1 waiters. */
int dx_shmfence_trigger(void *addr)
{
    int previous;

    if (addr == NULL) {
        errno = EINVAL;
        return -1;
    }
    previous = __sync_val_compare_and_swap((int *)addr, 0, 1);
    if (previous == -1) {
        __atomic_store_n((int *)addr, 1, __ATOMIC_RELEASE);
        if (syscall(SYS_futex, addr, FUTEX_WAKE, INT_MAX, NULL, NULL, 0) < 0)
            return -1;
    }
    return 0;
}

int dx_shmfence_reset(void *addr)
{
    if (addr == NULL) {
        errno = EINVAL;
        return -1;
    }
    __sync_bool_compare_and_swap((int *)addr, 1, 0);
    return 0;
}

int dx_shmfence_query(void *addr)
{
    if (addr == NULL) {
        errno = EINVAL;
        return -1;
    }
    return __atomic_load_n((int *)addr, __ATOMIC_ACQUIRE) == 1;
}

int dx_getpid(void) { return (int)getpid(); }

int dx_getuid(void) { return (int)getuid(); }

int dx_kill(int pid, int sig) { return kill((pid_t)pid, sig); }

int dx_wait_status(int pid, int *code, int *signal)
{
    int status = 0;
    pid_t done;

    if (code == NULL || signal == NULL) {
        errno = EINVAL;
        return -1;
    }
    do {
        done = waitpid((pid_t)pid, &status, WNOHANG);
    } while (done < 0 && errno == EINTR);
    if (done < 0)
        return -1;
    if (done == 0)
        return 0;
    if (WIFEXITED(status)) {
        *code = WEXITSTATUS(status);
        *signal = 0;
    } else if (WIFSIGNALED(status)) {
        *code = -1;
        *signal = WTERMSIG(status);
    } else {
        *code = -1;
        *signal = 0;
    }
    return 1;
}

static char **split_blob(const char *blob, int count)
{
    char **list;
    const char *cursor;
    int i;

    if (count < 0) {
        errno = EINVAL;
        return NULL;
    }
    list = calloc((size_t)count + 1, sizeof(char *));
    if (list == NULL)
        return NULL;
    if (count == 0)
        return list;
    if (blob == NULL) {
        free(list);
        errno = EINVAL;
        return NULL;
    }
    cursor = blob;
    for (i = 0; i < count; i++) {
        size_t len = strlen(cursor);
        char *copy = malloc(len + 1);

        if (copy == NULL) {
            int j;
            for (j = 0; j < i; j++)
                free(list[j]);
            free(list);
            return NULL;
        }
        memcpy(copy, cursor, len + 1);
        list[i] = copy;
        cursor += len + 1;
    }
    list[count] = NULL;
    return list;
}

static void free_blob(char **list, int count)
{
    int i;

    if (list == NULL)
        return;
    for (i = 0; i < count; i++)
        free(list[i]);
    free(list);
}

static char **build_environment(char **overrides, int envc)
{
    size_t base = 0;
    char **out;
    int *used;
    int i;
    int j;
    size_t at = 0;

    if (environ != NULL) {
        while (environ[base] != NULL)
            base++;
    }
    out = calloc(base + (size_t)envc + 1, sizeof(char *));
    used = calloc((size_t)(envc > 0 ? envc : 1), sizeof(int));
    if (out == NULL || used == NULL) {
        free(out);
        free(used);
        return NULL;
    }
    for (i = 0; environ != NULL && environ[i] != NULL; i++) {
        const char *entry = environ[i];
        const char *eq = strchr(entry, '=');
        size_t keylen = eq == NULL ? strlen(entry) : (size_t)(eq - entry);
        char *chosen = environ[i];

        for (j = 0; j < envc; j++) {
            if (overrides[j] == NULL)
                continue;
            if (strncmp(overrides[j], entry, keylen) == 0 &&
                overrides[j][keylen] == '=') {
                chosen = overrides[j];
                used[j] = 1;
                break;
            }
        }
        out[at++] = chosen;
    }
    for (j = 0; j < envc; j++) {
        if (overrides[j] != NULL && !used[j])
            out[at++] = overrides[j];
    }
    out[at] = NULL;
    free(used);
    return out;
}

int dx_spawn_activated(const char *argv_blob, int argc,
                       const char *env_blob, int envc,
                       const char *cwd, const int *fds, int fd_count,
                       int *out_pid, int *out_stdout, int *out_stderr)
{
    char **argv_list = NULL;
    char **env_list = NULL;
    char **envp = NULL;
    int *copies = NULL;
    int stdout_pipe[2] = {-1, -1};
    int stderr_pipe[2] = {-1, -1};
    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attr;
    int actions_ready = 0;
    int attr_ready = 0;
    int result = -1;
    pid_t pid = 0;
    int rc;
    int i;
    const char *null_path = "/dev/null";

    if (argv_blob == NULL || argc <= 0 || out_pid == NULL ||
        out_stdout == NULL || out_stderr == NULL || fd_count < 0 ||
        (fd_count > 0 && fds == NULL)) {
        errno = EINVAL;
        return -1;
    }
    argv_list = split_blob(argv_blob, argc);
    if (argv_list == NULL)
        goto out;
    env_list = split_blob(env_blob == NULL ? "" : env_blob, envc);
    if (env_list == NULL)
        goto out;
    envp = build_environment(env_list, envc);
    if (envp == NULL) {
        errno = ENOMEM;
        goto out;
    }
    copies = calloc((size_t)(fd_count > 0 ? fd_count : 1), sizeof(int));
    if (copies == NULL) {
        errno = ENOMEM;
        goto out;
    }
    for (i = 0; i < fd_count; i++) {
        copies[i] = fcntl(fds[i], F_DUPFD_CLOEXEC, 64);
        if (copies[i] < 0)
            goto out;
    }
    if (pipe2(stdout_pipe, O_CLOEXEC | O_NONBLOCK) < 0)
        goto out;
    if (pipe2(stderr_pipe, O_CLOEXEC | O_NONBLOCK) < 0)
        goto out;
    rc = posix_spawn_file_actions_init(&actions);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    actions_ready = 1;
    rc = posix_spawn_file_actions_addopen(&actions, 0, null_path, O_RDONLY, 0);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_adddup2(&actions, stdout_pipe[1], 1);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_addclose(&actions, stdout_pipe[1]);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_addclose(&actions, stdout_pipe[0]);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_adddup2(&actions, stderr_pipe[1], 2);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_addclose(&actions, stderr_pipe[1]);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_addclose(&actions, stderr_pipe[0]);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    for (i = 0; i < fd_count; i++) {
        rc = posix_spawn_file_actions_adddup2(&actions, copies[i], 3 + i);
        if (rc != 0) {
            errno = rc;
            goto out;
        }
        rc = posix_spawn_file_actions_addclose(&actions, copies[i]);
        if (rc != 0) {
            errno = rc;
            goto out;
        }
    }
    if (cwd != NULL && cwd[0] != '\0') {
        rc = posix_spawn_file_actions_addchdir_np(&actions, cwd);
        if (rc != 0) {
            errno = rc;
            goto out;
        }
    }
    rc = posix_spawnattr_init(&attr);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    attr_ready = 1;
    {
        sigset_t empty;
        sigset_t all;

        sigemptyset(&empty);
        sigfillset(&all);
        rc = posix_spawnattr_setsigmask(&attr, &empty);
        if (rc == 0)
            rc = posix_spawnattr_setsigdefault(&attr, &all);
        if (rc == 0)
            rc = posix_spawnattr_setflags(&attr,
                (short)(POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF));
        if (rc != 0) {
            errno = rc;
            goto out;
        }
    }
    rc = posix_spawnp(&pid, argv_list[0], &actions, &attr, argv_list, envp);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    close(stdout_pipe[1]);
    stdout_pipe[1] = -1;
    close(stderr_pipe[1]);
    stderr_pipe[1] = -1;
    *out_pid = (int)pid;
    *out_stdout = stdout_pipe[0];
    *out_stderr = stderr_pipe[0];
    stdout_pipe[0] = -1;
    stderr_pipe[0] = -1;
    result = 0;

out:
    {
        int saved = errno;

        if (actions_ready)
            posix_spawn_file_actions_destroy(&actions);
        if (attr_ready)
            posix_spawnattr_destroy(&attr);
        if (copies != NULL) {
            for (i = 0; i < fd_count; i++) {
                if (copies[i] >= 0)
                    close(copies[i]);
            }
            free(copies);
        }
        if (stdout_pipe[0] >= 0)
            close(stdout_pipe[0]);
        if (stdout_pipe[1] >= 0)
            close(stdout_pipe[1]);
        if (stderr_pipe[0] >= 0)
            close(stderr_pipe[0]);
        if (stderr_pipe[1] >= 0)
            close(stderr_pipe[1]);
        free_blob(argv_list, argc);
        free_blob(env_list, envc);
        free(envp);
        errno = saved;
    }
    return result;
}

int dx_errno(void) { return errno; }

const char *dx_strerror(int err) { return strerror(err); }

