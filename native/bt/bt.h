/*
 * bt.h — flat C ABI for libdominux-bt.so.1 (dxbt_*).
 *
 * The library is the kernel-facing foundation of the Bluetooth stack:
 * mgmt control-channel framing, AF_BLUETOOTH socket wrappers, classic HIDP
 * ioctls and /dev/uhid. Protocol state machines, SDP/ATT/GATT and the
 * BlueZ-compatible object model live in JS under src/bt. No BlueZ, bluetooth
 * daemon or kernel-internal header is linked or included.
 *
 * Lifecycle and polling:
 *   dxbt_start()/dxbt_stop() are idempotent. dxbt_fd() is the library-owned
 *   epoll fd (-1 when stopped) and must not be closed by the caller.
 *   dxbt_dispatch(timeout_ms) performs one bounded epoll wait, converts
 *   readiness into fixed dxbt_event records and fires the subscriber callback
 *   only from inside this call. The event ring is bounded (DXBT_EVENT_RING);
 *   an overflow drops the oldest record and inserts DXBT_EV_OVERFLOW.
 *   dxbt_events(out, capacity) copies up to capacity records out of the ring
 *   (capacity is a record count, not bytes).
 *   dxbt_watch/unwatch register caller-owned fds with the epoll fd; the
 *   library never closes a watched fd.
 *
 * mgmt transport:
 *   dxbt_mgmt_open() creates a nonblocking AF_BLUETOOTH/BTPROTO_HCI socket
 *   bound to sockaddr_hci{HCI_DEV_NONE, HCI_CHANNEL_CONTROL} and returns its
 *   fd (-1 when stopped). dxbt_mgmt_send/recv exchange raw mgmt frames; JS
 *   owns the header and payload encoding. The fd is closed by dxbt_stop() or
 *   dxbt_close().
 *
 * Sockets:
 *   dxbt_sock_open(proto) accepts DXBT_PROTO_L2CAP (0), DXBT_PROTO_SCO (2),
 *   DXBT_PROTO_RFCOMM (3) or DXBT_PROTO_HIDP (6). Socket fds are nonblocking
 *   and close-on-exec. An in-progress nonblocking connect returns DXBT_OK;
 *   a busy send/recv returns DXBT_ERR_AGAIN. dxbt_close(fd) closes any fd.
 *   Addresses are BlueZ text ("AA:BB:CC:DD:EE:FF"); conversion to packed
 *   little-endian bdaddr_t happens here.
 *
 * HIDP:
 *   dxbt_hidp_add() opens an internal BTPROTO_HIDP socket, issues
 *   HIDPCONNADD with the two connected L2CAP socket fds and report
 *   descriptor, and closes the internal socket. The kernel retains the two
 *   L2CAP sockets; the caller may close its fds after success.
 *   dxbt_hidp_del() issues HIDPCONNDEL for the address.
 *
 * UHID:
 *   dxbt_uhid_open() opens /dev/uhid (nonblocking, close-on-exec).
 *   dxbt_uhid_create() writes UHID_CREATE2. dxbt_uhid_send(fd, kind,
 *   report_id, data, len) writes UHID_INPUT2 for DXBT_UHID_KIND_INPUT;
 *   report_id in 1..255 is prepended to the report bytes, 0 sends data as-is.
 *   dxbt_uhid_close() closes the fd; dxbt_uhid_destroy() writes UHID_DESTROY
 *   and closes.
 *
 * Media (M5) is not built yet: dxbt_media_* and dxbt_audio_caps() return
 * DXBT_ERR_UNSUPPORTED and HID remains available.
 *
 * All functions return 0 or a positive value on success, or one of the
 * negative DXBT_* codes. They never abort, exit or throw. Strings returned
 * by dxbt_error()/dxbt_buffer() are host-owned and valid until the next call
 * or dxbt_dispatch().
 */
#ifndef DOMINUX_BT_H
#define DOMINUX_BT_H

#include "../dominux_export.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define DXBT_ABI_VERSION 1

#define DXBT_OK 0
#define DXBT_ERR (-1)
#define DXBT_NO_LIB (-2)
#define DXBT_ERR_AGAIN (-3)
#define DXBT_ERR_PERM (-4)
#define DXBT_ERR_INVALID (-5)
#define DXBT_ERR_UNSUPPORTED (-6)
#define DXBT_ERR_NO_DEVICE (-7)
#define DXBT_ERR_IO (-8)

#define DXBT_TEXT 256
#define DXBT_EVENT_RING 256
#define DXBT_EVENT_DATA_MAX 64
#define DXBT_MAX_WATCHES 64
#define DXBT_SNAPSHOT_MAX 1024

#define DXBT_EVENT_SIZE 88

#define DXBT_PROTO_L2CAP 0
#define DXBT_PROTO_SCO 2
#define DXBT_PROTO_RFCOMM 3
#define DXBT_PROTO_HIDP 6

#define DXBT_SECURITY_SDP 0
#define DXBT_SECURITY_LOW 1
#define DXBT_SECURITY_MEDIUM 2
#define DXBT_SECURITY_HIGH 3
#define DXBT_SECURITY_FIPS 4

#define DXBT_WATCH_READ 1
#define DXBT_WATCH_WRITE 2
#define DXBT_WATCH_BOTH 3

#define DXBT_UHID_KIND_INPUT 1

enum dxbt_event_kind {
    DXBT_EV_READY = 1,
    DXBT_EV_STATE = 2,
    DXBT_EV_OVERFLOW = 3,
    DXBT_EV_ERROR = 4
};

/* Fixed 88-byte record. Offsets: kind 0, fd 4, token 8, error 12, len 16,
   reserved 20, data 24. */
typedef struct {
    int32_t kind;
    int32_t fd;
    int32_t token;
    int32_t error;
    uint32_t len;
    uint32_t reserved;
    uint8_t data[DXBT_EVENT_DATA_MAX];
} dxbt_event;

typedef void (*dxbt_event_cb)(const dxbt_event *event, void *user);

DX_EXPORT int dxbt_abi(void);
DX_EXPORT const char *dxbt_error(void);
DX_EXPORT int dxbt_start(void);
DX_EXPORT void dxbt_stop(void);
DX_EXPORT int dxbt_fd(void);
DX_EXPORT int dxbt_dispatch(int timeout_ms);
DX_EXPORT int dxbt_subscribe(dxbt_event_cb cb, void *user);
DX_EXPORT int dxbt_events(void *out, int capacity);
DX_EXPORT int dxbt_watch(int fd, int token, int kind);
DX_EXPORT int dxbt_unwatch(int token);

DX_EXPORT int dxbt_mgmt_open(void);
DX_EXPORT long dxbt_mgmt_send(const void *frame, size_t len);
DX_EXPORT long dxbt_mgmt_recv(void *buf, size_t cap);

DX_EXPORT int dxbt_sock_open(int proto);
DX_EXPORT int dxbt_l2cap_bind(int fd, const char *addr_text, int addr_type, int psm, int cid);
DX_EXPORT int dxbt_l2cap_connect(int fd, const char *addr_text, int addr_type, int psm, int cid);
DX_EXPORT int dxbt_rfcomm_bind(int fd, const char *addr_text, int channel);
DX_EXPORT int dxbt_rfcomm_connect(int fd, const char *addr_text, int channel);
DX_EXPORT int dxbt_sco_connect(int fd, const char *addr_text);
DX_EXPORT int dxbt_accept(int fd);
DX_EXPORT int dxbt_set_security(int fd, int level);
DX_EXPORT long dxbt_send(int fd, const void *buf, size_t len);
DX_EXPORT long dxbt_recv(int fd, void *buf, size_t cap);
DX_EXPORT int dxbt_close(int fd);
DX_EXPORT int dxbt_set_nonblock(int fd);

DX_EXPORT int dxbt_hidp_add(int ctrl_fd, int intr_fd, const void *rd, size_t rd_len,
                            const char *name, int vendor, int product, int version, int subclass);
DX_EXPORT int dxbt_hidp_del(const char *addr_text);

DX_EXPORT int dxbt_uhid_open(void);
DX_EXPORT int dxbt_uhid_create(int fd, const void *rd, size_t rd_len, const char *name,
                               int vendor, int product, int bus);
DX_EXPORT int dxbt_uhid_send(int fd, int kind, int report_id, const void *data, size_t len);
DX_EXPORT int dxbt_uhid_close(int fd);
DX_EXPORT int dxbt_uhid_destroy(int fd);

DX_EXPORT int dxbt_media_start(int token, int ring_fd, int direction, int rate, int channels);
DX_EXPORT int dxbt_media_stop(int token);
DX_EXPORT int dxbt_media_set_volume(int token, int milli);
DX_EXPORT int dxbt_audio_caps(void);
DX_EXPORT int dxbt_snapshot(void);
DX_EXPORT const void *dxbt_buffer(void);

#ifdef __cplusplus
}
#endif

#endif
