#define _GNU_SOURCE

#include "bt_internal.h"

#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

_Static_assert(sizeof(dxbt_sockaddr_hci) == 6, "sockaddr_hci layout");
_Static_assert(sizeof(dxbt_sockaddr_l2) == 14, "sockaddr_l2 layout");
_Static_assert(offsetof(dxbt_sockaddr_l2, psm) == 2, "sockaddr_l2.psm");
_Static_assert(offsetof(dxbt_sockaddr_l2, bdaddr) == 4, "sockaddr_l2.bdaddr");
_Static_assert(offsetof(dxbt_sockaddr_l2, cid) == 10, "sockaddr_l2.cid");
_Static_assert(offsetof(dxbt_sockaddr_l2, bdaddr_type) == 12, "sockaddr_l2.bdaddr_type");
_Static_assert(sizeof(dxbt_sockaddr_rc) == 10, "sockaddr_rc layout");
_Static_assert(sizeof(dxbt_sockaddr_sco) == 8, "sockaddr_sco layout");

static int hex_digit(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

int dxbt_parse_bdaddr(const char *text, dxbt_bdaddr *out)
{
    if (out == NULL) return DXBT_ERR_INVALID;
    memset(out, 0, sizeof(*out));
    if (text == NULL || text[0] == '\0') return DXBT_OK;
    if (strlen(text) != 17) {
        dxbt_set_error("bt: invalid BD_ADDR text");
        return DXBT_ERR_INVALID;
    }
    uint8_t bytes[6];
    for (int i = 0; i < 6; i++) {
        int hi = hex_digit(text[i * 3]);
        int lo = hex_digit(text[i * 3 + 1]);
        if (hi < 0 || lo < 0) {
            dxbt_set_error("bt: invalid BD_ADDR text");
            return DXBT_ERR_INVALID;
        }
        if (i < 5 && text[i * 3 + 2] != ':') {
            dxbt_set_error("bt: invalid BD_ADDR separators");
            return DXBT_ERR_INVALID;
        }
        bytes[i] = (uint8_t)((hi << 4) | lo);
    }
    for (int i = 0; i < 6; i++) out->b[i] = bytes[5 - i];
    return DXBT_OK;
}

static uint16_t le16(uint16_t value)
{
#if defined(__BYTE_ORDER__) && __BYTE_ORDER__ == __ORDER_BIG_ENDIAN__
    return (uint16_t)((value >> 8) | (uint16_t)(value << 8));
#else
    return value;
#endif
}

static int valid_bdaddr_type(int type)
{
    return type >= 0 && type <= 2;
}

int dxbt_sock_open(int proto)
{
    int type;
    switch (proto) {
    case DXBT_BTPROTO_L2CAP:
        type = SOCK_SEQPACKET;
        break;
    case DXBT_BTPROTO_SCO:
        type = SOCK_SEQPACKET;
        break;
    case DXBT_BTPROTO_RFCOMM:
        type = SOCK_STREAM;
        break;
    case DXBT_BTPROTO_HIDP:
        type = SOCK_RAW;
        break;
    default:
        dxbt_set_error("sock: unsupported protocol %d", proto);
        return DXBT_ERR_UNSUPPORTED;
    }
    int fd = socket(DXBT_AF_BLUETOOTH, type | SOCK_CLOEXEC | SOCK_NONBLOCK, proto);
    if (fd < 0) return dxbt_error_from_errno("sock: socket", errno);
    return fd;
}

static int l2cap_address(const char *addr_text, int addr_type, int psm, int cid,
                         dxbt_sockaddr_l2 *out)
{
    if (out == NULL || psm < 0 || psm > 0xffff || cid < 0 || cid > 0xffff) return DXBT_ERR_INVALID;
    if (psm != 0 && cid != 0) {
        dxbt_set_error("l2cap: psm and cid are exclusive");
        return DXBT_ERR_INVALID;
    }
    if (psm == 0 && cid == 0) {
        dxbt_set_error("l2cap: psm or cid is required");
        return DXBT_ERR_INVALID;
    }
    if (!valid_bdaddr_type(addr_type)) {
        dxbt_set_error("l2cap: invalid address type");
        return DXBT_ERR_INVALID;
    }
    dxbt_bdaddr addr;
    int parsed = dxbt_parse_bdaddr(addr_text, &addr);
    if (parsed != DXBT_OK) return parsed;
    memset(out, 0, sizeof(*out));
    out->family = DXBT_AF_BLUETOOTH;
    out->psm = le16((uint16_t)psm);
    out->bdaddr = addr;
    out->cid = le16((uint16_t)cid);
    out->bdaddr_type = (uint8_t)addr_type;
    return DXBT_OK;
}

int dxbt_l2cap_bind(int fd, const char *addr_text, int addr_type, int psm, int cid)
{
    if (fd < 0) return DXBT_ERR_INVALID;
    dxbt_sockaddr_l2 addr;
    int prepared = l2cap_address(addr_text, addr_type, psm, cid, &addr);
    if (prepared != DXBT_OK) return prepared;
    if (bind(fd, (const struct sockaddr *)&addr, (socklen_t)sizeof(addr)) != 0) {
        return dxbt_error_from_errno("l2cap: bind", errno);
    }
    return DXBT_OK;
}

int dxbt_l2cap_connect(int fd, const char *addr_text, int addr_type, int psm, int cid)
{
    if (fd < 0) return DXBT_ERR_INVALID;
    dxbt_sockaddr_l2 addr;
    int prepared = l2cap_address(addr_text, addr_type, psm, cid, &addr);
    if (prepared != DXBT_OK) return prepared;
    if (connect(fd, (const struct sockaddr *)&addr, (socklen_t)sizeof(addr)) != 0) {
        if (errno == EINPROGRESS || errno == EALREADY || errno == EISCONN) return DXBT_OK;
        return dxbt_error_from_errno("l2cap: connect", errno);
    }
    return DXBT_OK;
}

static int rfcomm_address(const char *addr_text, int channel, dxbt_sockaddr_rc *out)
{
    if (out == NULL || channel < 1 || channel > 30) {
        dxbt_set_error("rfcomm: invalid channel");
        return DXBT_ERR_INVALID;
    }
    dxbt_bdaddr addr;
    int parsed = dxbt_parse_bdaddr(addr_text, &addr);
    if (parsed != DXBT_OK) return parsed;
    memset(out, 0, sizeof(*out));
    out->family = DXBT_AF_BLUETOOTH;
    out->bdaddr = addr;
    out->channel = (uint8_t)channel;
    return DXBT_OK;
}

int dxbt_rfcomm_bind(int fd, const char *addr_text, int channel)
{
    if (fd < 0) return DXBT_ERR_INVALID;
    dxbt_sockaddr_rc addr;
    int prepared = rfcomm_address(addr_text, channel, &addr);
    if (prepared != DXBT_OK) return prepared;
    if (bind(fd, (const struct sockaddr *)&addr, (socklen_t)sizeof(addr)) != 0) {
        return dxbt_error_from_errno("rfcomm: bind", errno);
    }
    return DXBT_OK;
}

int dxbt_rfcomm_connect(int fd, const char *addr_text, int channel)
{
    if (fd < 0) return DXBT_ERR_INVALID;
    dxbt_sockaddr_rc addr;
    int prepared = rfcomm_address(addr_text, channel, &addr);
    if (prepared != DXBT_OK) return prepared;
    if (connect(fd, (const struct sockaddr *)&addr, (socklen_t)sizeof(addr)) != 0) {
        if (errno == EINPROGRESS || errno == EALREADY || errno == EISCONN) return DXBT_OK;
        return dxbt_error_from_errno("rfcomm: connect", errno);
    }
    return DXBT_OK;
}

int dxbt_sco_connect(int fd, const char *addr_text)
{
    if (fd < 0) return DXBT_ERR_INVALID;
    dxbt_bdaddr addr;
    int parsed = dxbt_parse_bdaddr(addr_text, &addr);
    if (parsed != DXBT_OK) return parsed;
    dxbt_sockaddr_sco sa;
    memset(&sa, 0, sizeof(sa));
    sa.family = DXBT_AF_BLUETOOTH;
    sa.bdaddr = addr;
    if (connect(fd, (const struct sockaddr *)&sa, (socklen_t)sizeof(sa)) != 0) {
        if (errno == EINPROGRESS || errno == EALREADY || errno == EISCONN) return DXBT_OK;
        return dxbt_error_from_errno("sco: connect", errno);
    }
    return DXBT_OK;
}

int dxbt_accept(int fd)
{
    if (fd < 0) return DXBT_ERR_INVALID;
    int accepted = accept4(fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
    if (accepted < 0) return dxbt_error_from_errno("sock: accept", errno);
    return accepted;
}

int dxbt_set_security(int fd, int level)
{
    if (fd < 0) return DXBT_ERR_INVALID;
    if (level < DXBT_SECURITY_LOW || level > DXBT_SECURITY_FIPS) {
        dxbt_set_error("sock: invalid security level %d", level);
        return DXBT_ERR_INVALID;
    }
    dxbt_bt_security sec;
    memset(&sec, 0, sizeof(sec));
    sec.level = (uint8_t)level;
    if (setsockopt(fd, DXBT_SOL_BLUETOOTH, DXBT_BT_SECURITY, &sec, sizeof(sec)) != 0) {
        return dxbt_error_from_errno("sock: BT_SECURITY", errno);
    }
    return DXBT_OK;
}

long dxbt_send(int fd, const void *buf, size_t len)
{
    if (fd < 0 || (buf == NULL && len > 0)) {
        dxbt_set_error("sock: invalid send arguments");
        return DXBT_ERR_INVALID;
    }
    ssize_t sent;
    do {
        sent = send(fd, buf, len, MSG_NOSIGNAL | MSG_DONTWAIT);
    } while (sent < 0 && errno == EINTR);
    if (sent < 0) return dxbt_error_from_errno("sock: send", errno);
    return (long)sent;
}

long dxbt_recv(int fd, void *buf, size_t cap)
{
    if (fd < 0 || buf == NULL || cap == 0) {
        dxbt_set_error("sock: invalid receive arguments");
        return DXBT_ERR_INVALID;
    }
    ssize_t got;
    do {
        got = recv(fd, buf, cap, MSG_DONTWAIT);
    } while (got < 0 && errno == EINTR);
    if (got < 0) return dxbt_error_from_errno("sock: recv", errno);
    return (long)got;
}

int dxbt_close(int fd)
{
    if (fd < 0) return DXBT_ERR_INVALID;
    if (fd == dxbt_global.mgmt_fd) dxbt_global.mgmt_fd = -1;
    if (close(fd) != 0) return dxbt_error_from_errno("sock: close", errno);
    return DXBT_OK;
}

int dxbt_set_nonblock(int fd)
{
    if (fd < 0) return DXBT_ERR_INVALID;
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags < 0) return dxbt_error_from_errno("sock: fcntl F_GETFL", errno);
    if ((flags & O_NONBLOCK) != 0) return DXBT_OK;
    if (fcntl(fd, F_SETFL, flags | O_NONBLOCK) != 0) return dxbt_error_from_errno("sock: fcntl F_SETFL", errno);
    return DXBT_OK;
}
