/*
 * bt_abi.h — dominux's own declarations of the Linux Bluetooth kernel ABI.
 *
 * The values and layouts match the stable kernel UAPI/user ABI used by
 * AF_BLUETOOTH sockets, mgmt, HIDP and /dev/uhid, but no BlueZ or kernel
 * header is included or copied. Keep this file independent of libc headers
 * beyond the ioctl number macro.
 */
#ifndef DOMINUX_BT_ABI_H
#define DOMINUX_BT_ABI_H

#include <stddef.h>
#include <stdint.h>
#include <sys/ioctl.h>

#define DXBT_AF_BLUETOOTH 31

#define DXBT_BTPROTO_L2CAP 0
#define DXBT_BTPROTO_HCI 1
#define DXBT_BTPROTO_SCO 2
#define DXBT_BTPROTO_RFCOMM 3
#define DXBT_BTPROTO_BNEP 4
#define DXBT_BTPROTO_HIDP 6
#define DXBT_BTPROTO_AVDTP 7

#define DXBT_HCI_DEV_NONE 0xffff
#define DXBT_HCI_CHANNEL_CONTROL 3

#define DXBT_SOL_BLUETOOTH 274
#define DXBT_BT_SECURITY 4

#define DXBT_L2CAP_CID_ATT 4
#define DXBT_L2CAP_PSM_SDP 1

#define DXBT_MGMT_HDR_SIZE 6
#define DXBT_MGMT_MAX_PAYLOAD 0xffff
#define DXBT_MGMT_MAX_FRAME (DXBT_MGMT_HDR_SIZE + DXBT_MGMT_MAX_PAYLOAD)

typedef struct {
    uint8_t b[6];
} __attribute__((packed)) dxbt_bdaddr;

typedef struct {
    uint16_t family;
    uint16_t dev;
    uint16_t channel;
} dxbt_sockaddr_hci;

typedef struct {
    uint16_t family;
    uint16_t psm;
    dxbt_bdaddr bdaddr;
    uint16_t cid;
    uint8_t bdaddr_type;
} dxbt_sockaddr_l2;

typedef struct {
    uint16_t family;
    dxbt_bdaddr bdaddr;
    uint8_t channel;
} dxbt_sockaddr_rc;

typedef struct {
    uint16_t family;
    dxbt_bdaddr bdaddr;
} dxbt_sockaddr_sco;

typedef struct {
    uint8_t level;
    uint8_t key_size;
} dxbt_bt_security;

typedef struct {
    int ctrl_sock;
    int intr_sock;
    uint16_t parser;
    uint16_t rd_size;
    uint8_t *rd_data;
    uint8_t country;
    uint8_t subclass;
    uint16_t vendor;
    uint16_t product;
    uint16_t version;
    uint32_t flags;
    uint32_t idle_to;
    char name[128];
} dxbt_hidp_connadd_req;

typedef struct {
    dxbt_bdaddr bdaddr;
    uint32_t flags;
} dxbt_hidp_conndel_req;

#define DXBT_HIDPCONNADD _IOW('H', 200, int)
#define DXBT_HIDPCONNDEL _IOW('H', 201, int)

#define DXBT_UHID_DATA_MAX 4096
#define DXBT_UHID_RD_MAX 4096
#define DXBT_HID_MAX_DESCRIPTOR_SIZE 4096

#define DXBT_UHID_DESTROY 1
#define DXBT_UHID_CREATE2 11
#define DXBT_UHID_INPUT2 12
#define DXBT_UHID_GET_REPORT 9
#define DXBT_UHID_GET_REPORT_REPLY 10
#define DXBT_UHID_SET_REPORT 13
#define DXBT_UHID_SET_REPORT_REPLY 14

typedef struct {
    uint8_t name[128];
    uint8_t phys[64];
    uint8_t uniq[64];
    uint16_t rd_size;
    uint16_t bus;
    uint32_t vendor;
    uint32_t product;
    uint32_t version;
    uint32_t country;
    uint8_t rd_data[DXBT_HID_MAX_DESCRIPTOR_SIZE];
} __attribute__((packed)) dxbt_uhid_create2_req;

typedef struct {
    uint16_t size;
    uint8_t data[DXBT_UHID_DATA_MAX];
} __attribute__((packed)) dxbt_uhid_input2_req;

typedef struct {
    uint32_t type;
    union {
        dxbt_uhid_create2_req create2;
        dxbt_uhid_input2_req input2;
    } u;
} __attribute__((packed)) dxbt_uhid_event;

#endif
