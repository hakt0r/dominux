/*
 * bt_internal.h — hidden state and helpers shared by the native bt sources.
 */
#ifndef DOMINUX_BT_INTERNAL_H
#define DOMINUX_BT_INTERNAL_H

#include "bt.h"
#include "bt_abi.h"

#include <stddef.h>
#include <stdint.h>

typedef struct {
    int used;
    int fd;
    int token;
    int kind;
} dxbt_watch_slot;

typedef struct {
    int started;
    int epoll_fd;
    int mgmt_fd;
    char error[DXBT_TEXT];
    dxbt_event_cb callback;
    void *user;
    dxbt_watch_slot watches[DXBT_MAX_WATCHES];
    dxbt_event events[DXBT_EVENT_RING];
    uint32_t event_head;
    uint32_t event_tail;
    uint32_t event_count;
    uint32_t event_dropped;
    uint32_t version;
    uint32_t snapshot_version;
    char snapshot[DXBT_SNAPSHOT_MAX];
} dxbt_state;

extern dxbt_state dxbt_global;

void dxbt_set_error(const char *fmt, ...);
int dxbt_error_from_errno(const char *what, int err);
void dxbt_event_push(const dxbt_event *event);
int dxbt_parse_bdaddr(const char *text, dxbt_bdaddr *out);

#endif
