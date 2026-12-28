#ifndef DOMINUX_SHIM_H
#define DOMINUX_SHIM_H

#include "dominux_export.h"

#include <stddef.h>
#include <sys/types.h>

#ifdef __cplusplus
extern "C" {
#endif

DX_EXPORT void *dx_alloc(size_t bytes);
DX_EXPORT void dx_free(void *ptr);
DX_EXPORT void *dx_mmap(size_t length, int prot, int flags, int fd, long offset);
DX_EXPORT int dx_munmap(void *ptr, size_t length);

/* Write the address of `value` into the pointer-sized field at base+offset.
   JS holds only opaque handles, so a struct field that the kernel reads as an
   address is filled here, never by encoding the handle numerically. */
DX_EXPORT int dx_poke_ptr(void *base, size_t offset, void *value);

/* Read the pointer-sized field at base+offset back as an opaque address. */
DX_EXPORT void *dx_peek_ptr(const void *base, size_t offset);

DX_EXPORT int dx_open(const char *path, int flags, int mode);
DX_EXPORT int dx_close(int fd);
DX_EXPORT long dx_read(int fd, void *buf, size_t count);
DX_EXPORT long dx_write(int fd, const void *buf, size_t count);
DX_EXPORT int dx_ioctl(int fd, unsigned long request, void *arg);
/* ioctl whose third argument is an integer value (EVIOCGRAB, VT_*). */
DX_EXPORT int dx_ioctl_val(int fd, unsigned long request, long value);
DX_EXPORT int dx_open_card(const char *path);

DX_EXPORT int dx_socket_unix(void);
DX_EXPORT int dx_bind_unix(int fd, const char *path, int mode);
DX_EXPORT int dx_socket_dgram_unix(void);
DX_EXPORT int dx_bind_dgram_unix(int fd, const char *path, int mode);
DX_EXPORT long dx_send_dgram_unix(int fd, const char *path, const void *buf, long count);
DX_EXPORT int dx_socket_tcp(void);
DX_EXPORT int dx_bind_tcp(int fd, int port);
/* Bind fd to a numeric IPv4/IPv6 host (or localhost). Returns 0 or -errno. */
DX_EXPORT int dx_bind_tcp_host(int fd, const char *host, int port);
DX_EXPORT int dx_set_nodelay(int fd);
/* Returns 4 or 6 for an internet peer, 0 for a unix peer, -1 on error. `out`
   receives the numeric text (empty for unix) and is always NUL-terminated. */
DX_EXPORT int dx_peer_addr(int fd, char *out, unsigned long len);
/* SO_PEERCRED: pid/uid/gid of the peer on a connected unix socket. */
DX_EXPORT int dx_peer_cred(int fd, int *pid, unsigned int *uid, unsigned int *gid);
DX_EXPORT int dx_listen(int fd, int backlog);
DX_EXPORT int dx_accept(int fd);
DX_EXPORT int dx_set_nonblock(int fd);

/* Blocking AF_UNIX SOCK_STREAM connect to a server socket path. The returned
   fd is close-on-exec and stays in blocking mode; EINTR is retried and any
   other failure leaves errno set by connect(2) and returns -1. */
DX_EXPORT int dx_connect_unix(const char *path);

/* Bound the time a blocking recv(2)/send(2) on fd may wait, using
   SO_RCVTIMEO. A negative value is EINVAL. The limit applies to each call,
   not to the connection lifetime; 0 disables it (block forever). */
DX_EXPORT int dx_set_timeout(int fd, int milliseconds);
DX_EXPORT long dx_recv(int fd, void *buf, size_t count);
DX_EXPORT long dx_send(int fd, const void *buf, size_t count);

/* ABI: fds[0..max_fds) are set to -1, received descriptors pack from index 0.
   A truncated SCM_RIGHTS control message fails with errno EMSGSIZE. */
DX_EXPORT long dx_recv_fds(int fd, void *buf, size_t count, int *fds, int max_fds);
DX_EXPORT long dx_send_fds(int fd, const void *buf, size_t count, const int *fds, int fd_count);

DX_EXPORT int dx_poll(void *fds, unsigned long nfds, int timeout_ms);

DX_EXPORT void *dx_shmat(int shmid);
DX_EXPORT void *dx_shmat_flags(int shmid, int flags);
DX_EXPORT int dx_shmdt(void *ptr);
DX_EXPORT long dx_shm_size(int shmid);
DX_EXPORT int dx_shm_new(long size);
DX_EXPORT int dx_shm_free(int shmid);
DX_EXPORT void *dx_ptr_offset(void *ptr, size_t offset);
DX_EXPORT long dx_fd_size(int fd);
DX_EXPORT int dx_memfd_create(const char *name, long size);
DX_EXPORT int dx_dup(int fd);
/* dup3(old, new, 0): new is inheritable (no CLOEXEC) for activation fd 3+. */
DX_EXPORT int dx_dup3(int oldfd, int newfd);
DX_EXPORT int dx_shmfence_trigger(void *addr);
DX_EXPORT int dx_shmfence_reset(void *addr);
DX_EXPORT int dx_shmfence_query(void *addr);

DX_EXPORT int dx_getpid(void);
DX_EXPORT int dx_getuid(void);
DX_EXPORT int dx_kill(int pid, int sig);
/* waitpid(pid, ..., WNOHANG): 1 exited (status filled), 0 running, -1 error. */
DX_EXPORT int dx_wait_status(int pid, int *code, int *signal);
/* Spawn argv with fds mapped onto 3..3+fd_count-1, /dev/null stdin and
   nonblocking stdout/stderr pipes. argv_blob/env_blob are NUL-separated. */
DX_EXPORT int dx_spawn_activated(const char *argv_blob, int argc,
                                const char *env_blob, int envc,
                                const char *cwd, const int *fds, int fd_count,
                                int *out_pid, int *out_stdout, int *out_stderr);
DX_EXPORT int dx_errno(void);
DX_EXPORT const char *dx_strerror(int err);

#ifdef __cplusplus
}
#endif

#endif
