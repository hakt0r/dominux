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
/* SO_PEERCRED: pid/uid/gid of the peer on a connected unix socket. */
DX_EXPORT int dx_peer_cred(int fd, int *pid, unsigned int *uid, unsigned int *gid);
DX_EXPORT int dx_set_nonblock(int fd);
DX_EXPORT void *dx_shmat(int shmid);
DX_EXPORT void *dx_shmat_flags(int shmid, int flags);
DX_EXPORT int dx_shmdt(void *ptr);
DX_EXPORT long dx_shm_size(int shmid);
DX_EXPORT int dx_shm_new(long size);
DX_EXPORT int dx_shm_free(int shmid);
DX_EXPORT void *dx_ptr_offset(void *ptr, size_t offset);
DX_EXPORT long dx_fd_size(int fd);
DX_EXPORT int dx_memfd_create(const char *name, long size);
DX_EXPORT int dx_shmfence_trigger(void *addr);
DX_EXPORT int dx_shmfence_reset(void *addr);
DX_EXPORT int dx_shmfence_query(void *addr);
DX_EXPORT int dx_errno(void);
DX_EXPORT const char *dx_strerror(int err);
#ifdef __cplusplus
}
#endif
#endif
