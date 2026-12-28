#define _GNU_SOURCE

#include "bt_internal.h"

#include <errno.h>
#include <stddef.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>

_Static_assert(sizeof(dxbt_hidp_connadd_req) == 168, "hidp_connadd_req layout");
_Static_assert(offsetof(dxbt_hidp_connadd_req, rd_data) == 16, "hidp_connadd_req.rd_data");
_Static_assert(offsetof(dxbt_hidp_connadd_req, subclass) == 25, "hidp_connadd_req.subclass");
_Static_assert(offsetof(dxbt_hidp_connadd_req, vendor) == 26, "hidp_connadd_req.vendor");
_Static_assert(offsetof(dxbt_hidp_connadd_req, name) == 40, "hidp_connadd_req.name");
_Static_assert(sizeof(dxbt_hidp_conndel_req) == 12, "hidp_conndel_req layout");

static int open_hidp_socket(void)
{
    int fd = socket(DXBT_AF_BLUETOOTH, SOCK_RAW | SOCK_CLOEXEC, DXBT_BTPROTO_HIDP);

    if (fd < 0) return dxbt_error_from_errno("hidp: socket", errno);
    return fd;
}

int dxbt_hidp_add(int ctrl_fd, int intr_fd, const void *rd, size_t rd_len, const char *name, int vendor, int product,
                  int version, int subclass)
{
    if (ctrl_fd < 0 || intr_fd < 0) {
        dxbt_set_error("hidp: control and interrupt sockets are required");
        return DXBT_ERR_INVALID;
    }
    if (rd == NULL || rd_len == 0 || rd_len > 0xffff) {
        dxbt_set_error("hidp: invalid report descriptor");
        return DXBT_ERR_INVALID;
    }
    if (vendor < 0 || vendor > 0xffff || product < 0 || product > 0xffff || version < 0 || version > 0xffff ||
        subclass < 0 || subclass > 0xff) {
        dxbt_set_error("hidp: id or subclass out of range");
        return DXBT_ERR_INVALID;
    }
    dxbt_hidp_connadd_req req;
    memset(&req, 0, sizeof(req));
    req.ctrl_sock = ctrl_fd;
    req.intr_sock = intr_fd;
    req.rd_size = (uint16_t)rd_len;
    req.rd_data = (uint8_t *)rd;
    req.subclass = (uint8_t)subclass;
    req.vendor = (uint16_t)vendor;
    req.product = (uint16_t)product;
    req.version = (uint16_t)version;
    if (name != NULL) {
        size_t len = strlen(name);
        if (len > sizeof(req.name) - 1) len = sizeof(req.name) - 1;
        memcpy(req.name, name, len);
        req.name[len] = '\0';
    }
    int sock = open_hidp_socket();
    if (sock < 0) return sock;
    int result = ioctl(sock, DXBT_HIDPCONNADD, &req);
    int err = errno;
    close(sock);
    if (result != 0) return dxbt_error_from_errno("hidp: HIDPCONNADD", err);
    return DXBT_OK;
}

int dxbt_hidp_del(const char *addr_text)
{
    dxbt_hidp_conndel_req req;

    memset(&req, 0, sizeof(req));
    int parsed = dxbt_parse_bdaddr(addr_text, &req.bdaddr);
    if (parsed != DXBT_OK) return parsed;
    if (addr_text == NULL || addr_text[0] == '\0') {
        dxbt_set_error("hidp: address is required");
        return DXBT_ERR_INVALID;
    }
    int sock = open_hidp_socket();
    if (sock < 0) return sock;
    int result = ioctl(sock, DXBT_HIDPCONNDEL, &req);
    int err = errno;
    close(sock);
    if (result != 0) return dxbt_error_from_errno("hidp: HIDPCONNDEL", err);
    return DXBT_OK;
}
