#define _GNU_SOURCE

#include "bt_internal.h"

#include <errno.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

int dxbt_mgmt_open(void)
{
    dxbt_state *s = &dxbt_global;

    if (s->mgmt_fd >= 0) return s->mgmt_fd;
    int fd = socket(DXBT_AF_BLUETOOTH, SOCK_RAW | SOCK_CLOEXEC | SOCK_NONBLOCK, DXBT_BTPROTO_HCI);
    if (fd < 0) return dxbt_error_from_errno("mgmt: socket", errno);
    dxbt_sockaddr_hci addr;
    memset(&addr, 0, sizeof(addr));
    addr.family = DXBT_AF_BLUETOOTH;
    addr.dev = DXBT_HCI_DEV_NONE;
    addr.channel = DXBT_HCI_CHANNEL_CONTROL;
    if (bind(fd, (const struct sockaddr *)&addr, (socklen_t)sizeof(addr)) != 0) {
        int err = errno;
        close(fd);
        return dxbt_error_from_errno("mgmt: bind control channel", err);
    }
    s->mgmt_fd = fd;
    return fd;
}

long dxbt_mgmt_send(const void *frame, size_t len)
{
    dxbt_state *s = &dxbt_global;

    if (s->mgmt_fd < 0) {
        dxbt_set_error("mgmt: socket is not open");
        return DXBT_ERR_NO_DEVICE;
    }
    if (frame == NULL || len == 0 || len > DXBT_MGMT_MAX_FRAME) {
        dxbt_set_error("mgmt: invalid frame");
        return DXBT_ERR_INVALID;
    }
    ssize_t sent;
    do {
        sent = send(s->mgmt_fd, frame, len, MSG_NOSIGNAL);
    } while (sent < 0 && errno == EINTR);
    if (sent < 0) return dxbt_error_from_errno("mgmt: send", errno);
    return (long)sent;
}

long dxbt_mgmt_recv(void *buf, size_t cap)
{
    dxbt_state *s = &dxbt_global;

    if (s->mgmt_fd < 0) {
        dxbt_set_error("mgmt: socket is not open");
        return DXBT_ERR_NO_DEVICE;
    }
    if (buf == NULL || cap == 0) {
        dxbt_set_error("mgmt: invalid receive buffer");
        return DXBT_ERR_INVALID;
    }
    if (cap > DXBT_MGMT_MAX_FRAME) cap = DXBT_MGMT_MAX_FRAME;
    ssize_t got;
    do {
        got = recv(s->mgmt_fd, buf, cap, MSG_DONTWAIT);
    } while (got < 0 && errno == EINTR);
    if (got < 0) return dxbt_error_from_errno("mgmt: recv", errno);
    return (long)got;
}
