#define _GNU_SOURCE

#include "dominux_shim_internal.h"

void *dx_alloc(size_t bytes) { return calloc(1, bytes == 0 ? 1 : bytes); }

void dx_free(void *ptr) { free(ptr); }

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

int dx_open(const char *path, int flags, int mode) { return open(path, flags, (mode_t)mode); }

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

int dx_ioctl(int fd, unsigned long request, void *arg) { return ioctl(fd, request, arg); }

int dx_ioctl_val(int fd, unsigned long request, long value) { return ioctl(fd, request, value); }

int dx_open_card(const char *path) { return open(path, O_RDWR | O_CLOEXEC); }

void *dx_shmat(int shmid)
{
    void *addr = shmat(shmid, NULL, 0);

    if (addr == (void *)-1) return NULL;
    return addr;
}

void *dx_shmat_flags(int shmid, int flags)
{
    void *addr = shmat(shmid, NULL, flags);

    if (addr == (void *)-1) return NULL;
    return addr;
}

int dx_shmdt(void *ptr) { return shmdt(ptr); }

long dx_shm_size(int shmid)
{
    struct shmid_ds info;

    if (shmctl(shmid, IPC_STAT, &info) < 0) return -1;
    return (long)info.shm_segsz;
}

int dx_shm_new(long size) { return shmget(IPC_PRIVATE, (size_t)size, IPC_CREAT | 0600); }

int dx_shm_free(int shmid) { return shmctl(shmid, IPC_RMID, NULL); }

void *dx_ptr_offset(void *ptr, size_t offset)
{
    if (ptr == NULL) return NULL;
    return (char *)ptr + offset;
}

long dx_fd_size(int fd)
{
    struct stat info;

    if (fstat(fd, &info) < 0) return -1;
    return (long)info.st_size;
}

int dx_memfd_create(const char *name, long size)
{
    int fd = memfd_create(name == NULL ? "dominux-shm" : name, MFD_CLOEXEC);
    int saved;

    if (fd < 0) return -1;
    if (size <= 0 || ftruncate(fd, (off_t)size) == 0) return fd;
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
        if (syscall(SYS_futex, addr, FUTEX_WAKE, INT_MAX, NULL, NULL, 0) < 0) return -1;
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

int dx_errno(void) { return errno; }

const char *dx_strerror(int err) { return strerror(err); }
