#define _GNU_SOURCE

#include "bt_internal.h"

#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int uhid_write_event(int fd, const dxbt_uhid_event *event, size_t len)
{
    if (fd < 0) {
        dxbt_set_error("uhid: invalid fd");
        return DXBT_ERR_INVALID;
    }
    ssize_t written;
    do {
        written = write(fd, event, len);
    } while (written < 0 && errno == EINTR);
    if (written < 0) return dxbt_error_from_errno("uhid: write", errno);
    if ((size_t)written != len) {
        dxbt_set_error("uhid: short write");
        return DXBT_ERR_IO;
    }
    return DXBT_OK;
}

int dxbt_uhid_open(void)
{
    int fd = open("/dev/uhid", O_RDWR | O_CLOEXEC | O_NONBLOCK);
    if (fd < 0) return dxbt_error_from_errno("uhid: cannot open /dev/uhid", errno);
    return fd;
}

int dxbt_uhid_create(int fd, const void *rd, size_t rd_len, const char *name,
                     int vendor, int product, int bus)
{
    if (rd == NULL || rd_len == 0 || rd_len > DXBT_UHID_RD_MAX) {
        dxbt_set_error("uhid: invalid report descriptor");
        return DXBT_ERR_INVALID;
    }
    if (vendor < 0 || product < 0 || bus < 0 || bus > 0xffff) {
        dxbt_set_error("uhid: id or bus out of range");
        return DXBT_ERR_INVALID;
    }
    dxbt_uhid_event event;
    memset(&event, 0, sizeof(event));
    event.type = DXBT_UHID_CREATE2;
    if (name != NULL) snprintf((char *)event.u.create2.name, sizeof(event.u.create2.name), "%s", name);
    event.u.create2.rd_size = (uint16_t)rd_len;
    event.u.create2.bus = (uint16_t)bus;
    event.u.create2.vendor = (uint32_t)vendor;
    event.u.create2.product = (uint32_t)product;
    memcpy(event.u.create2.rd_data, rd, rd_len);
    return uhid_write_event(fd, &event, sizeof(event));
}

int dxbt_uhid_send(int fd, int kind, int report_id, const void *data, size_t len)
{
    if (kind != DXBT_UHID_KIND_INPUT) {
        dxbt_set_error("uhid: unsupported event kind %d", kind);
        return DXBT_ERR_UNSUPPORTED;
    }
    if ((data == NULL && len > 0) || report_id < 0 || report_id > 255) {
        dxbt_set_error("uhid: invalid report arguments");
        return DXBT_ERR_INVALID;
    }
    size_t total = len + (report_id > 0 ? 1 : 0);
    if (total == 0 || total > DXBT_UHID_DATA_MAX) {
        dxbt_set_error("uhid: report data too large");
        return DXBT_ERR_INVALID;
    }
    dxbt_uhid_event event;
    memset(&event, 0, sizeof(event));
    event.type = DXBT_UHID_INPUT2;
    event.u.input2.size = (uint16_t)total;
    size_t offset = 0;
    if (report_id > 0) event.u.input2.data[offset++] = (uint8_t)report_id;
    if (len > 0) memcpy(event.u.input2.data + offset, data, len);
    size_t event_len = offsetof(dxbt_uhid_event, u.input2.data) + total;
    return uhid_write_event(fd, &event, event_len);
}

int dxbt_uhid_close(int fd)
{
    if (fd < 0) {
        dxbt_set_error("uhid: invalid fd");
        return DXBT_ERR_INVALID;
    }
    if (close(fd) != 0) return dxbt_error_from_errno("uhid: close", errno);
    return DXBT_OK;
}

int dxbt_uhid_destroy(int fd)
{
    if (fd < 0) {
        dxbt_set_error("uhid: invalid fd");
        return DXBT_ERR_INVALID;
    }
    dxbt_uhid_event event;
    memset(&event, 0, sizeof(event));
    event.type = DXBT_UHID_DESTROY;
    int result = uhid_write_event(fd, &event, offsetof(dxbt_uhid_event, u));
    int close_result = close(fd);
    if (result != DXBT_OK) return result;
    if (close_result != 0) return dxbt_error_from_errno("uhid: close", errno);
    return DXBT_OK;
}
