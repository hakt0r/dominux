#ifndef DOMINUX_SHIM_H
#define DOMINUX_SHIM_H

#include <stddef.h>
#include <sys/types.h>

#ifdef __cplusplus
extern "C" {
#endif

void *dx_alloc(size_t bytes);
void dx_free(void *ptr);
void *dx_mmap(size_t length, int prot, int flags, int fd, long offset);
int dx_munmap(void *ptr, size_t length);

int dx_open(const char *path, int flags, int mode);
int dx_close(int fd);
long dx_read(int fd, void *buf, size_t count);
long dx_write(int fd, const void *buf, size_t count);
int dx_ioctl(int fd, unsigned long request, void *arg);
int dx_open_card(const char *path);

int dx_socket_unix(void);
int dx_bind_unix(int fd, const char *path, int mode);
int dx_listen(int fd, int backlog);
int dx_accept(int fd);
int dx_set_nonblock(int fd);

/* Blocking AF_UNIX SOCK_STREAM connect to a server socket path. The returned
   fd is close-on-exec and stays in blocking mode; EINTR is retried and any
   other failure leaves errno set by connect(2) and returns -1. */
int dx_connect_unix(const char *path);

/* Bound the time a blocking recv(2)/send(2) on fd may wait, using
   SO_RCVTIMEO. A negative value is EINVAL. The limit applies to each call,
   not to the connection lifetime; 0 disables it (block forever). */
int dx_set_timeout(int fd, int milliseconds);
long dx_recv(int fd, void *buf, size_t count);
long dx_send(int fd, const void *buf, size_t count);

/* ABI: fds[0..max_fds) are set to -1, received descriptors pack from index 0.
   A truncated SCM_RIGHTS control message fails with errno EMSGSIZE. */
long dx_recv_fds(int fd, void *buf, size_t count, int *fds, int max_fds);
long dx_send_fds(int fd, const void *buf, size_t count, const int *fds, int fd_count);

int dx_poll(void *fds, unsigned long nfds, int timeout_ms);

int dx_getpid(void);
int dx_errno(void);
const char *dx_strerror(int err);

#ifdef __cplusplus
}
#endif

#endif
