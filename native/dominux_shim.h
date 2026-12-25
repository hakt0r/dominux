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

/* Write the address of `value` into the pointer-sized field at base+offset.
   JS holds only opaque handles, so a struct field that the kernel reads as an
   address is filled here, never by encoding the handle numerically. */
int dx_poke_ptr(void *base, size_t offset, void *value);

/* Read the pointer-sized field at base+offset back as an opaque address. */
void *dx_peek_ptr(const void *base, size_t offset);

int dx_open(const char *path, int flags, int mode);
int dx_close(int fd);
long dx_read(int fd, void *buf, size_t count);
long dx_write(int fd, const void *buf, size_t count);
int dx_ioctl(int fd, unsigned long request, void *arg);
int dx_open_card(const char *path);

int dx_socket_unix(void);
int dx_bind_unix(int fd, const char *path, int mode);
int dx_socket_tcp(void);
int dx_bind_tcp(int fd, int port);
int dx_set_nodelay(int fd);
/* Returns 4 or 6 for an internet peer, 0 for a unix peer, -1 on error. `out`
   receives the numeric text (empty for unix) and is always NUL-terminated. */
int dx_peer_addr(int fd, char *out, unsigned long len);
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

int dx_dup(int fd);
int dx_shmfence_trigger(void *addr);
int dx_shmfence_reset(void *addr);
int dx_shmfence_query(void *addr);

int dx_getpid(void);
int dx_errno(void);
const char *dx_strerror(int err);

/* WebKitGTK popup (GTK3 + WebKit2GTK 4.1). Every call is non-blocking and
   returns -1 on error; the GTK work happens on a dedicated thread created by
   the first dx_popup_open. `html` is a full document.

   dx_popup_poll copies one JSON message from the page into `buffer` and
   returns its length, 0 when no message is pending, -1 on error. Messages are
   bounded (8 KiB each, oldest dropped); the ring is drained one per call.
   dx_popup_alive returns 1 while a popup is open. dx_popup_close may be called
   twice. Built with -DDX_NO_WEBKIT, every entry point returns -1. */
int dx_popup_open(const char *html, int x, int y, int width, int height);
int dx_popup_update(const char *html);
int dx_popup_prefetch(const char *html, int width, int height);
int dx_popup_move(int x, int y, int width, int height);
int dx_popup_eval(const char *script);
int dx_popup_grab(int enable);
int dx_popup_close(void);
int dx_popup_poll(char *buffer, int capacity);
int dx_popup_frame(char *buffer, int capacity, char *meta);
int dx_popup_alive(void);

#ifdef __cplusplus
}
#endif

#endif
