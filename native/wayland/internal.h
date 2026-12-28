#ifndef DOMINUX_WAYLAND_INTERNAL_H
#define DOMINUX_WAYLAND_INTERNAL_H
#define _GNU_SOURCE
#include "wayland.h"
#include "protocol/fractional-scale-v1-server-protocol.h"
#include "protocol/linux-dmabuf-unstable-v1-server-protocol.h"
#include "protocol/viewporter-server-protocol.h"
#include "protocol/xdg-decoration-unstable-v1-server-protocol.h"
#include "protocol/xdg-shell-server-protocol.h"
#include <wayland-server-core.h>
#include <wayland-server-protocol.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <time.h>
#include <unistd.h>
#define UNUSED(value) ((void)(value))
#define DXWL_SEAT_ID 1
#define DXWL_EVENT_CHUNK 128
#define DXWL_EVENT_MAX 16384
#define DXWL_CLOSE_TIMEOUT_MS 2000
#define DXWL_DATA_PUMP_BYTES (256u * 1024u)
#define DXWL_NO_PENDING (-2)
#define DXWL_PATH_MAX 512
#define DXWL_NAME_MAX 128
#define DXWL_SEAT_CAPS (WL_SEAT_CAPABILITY_POINTER | WL_SEAT_CAPABILITY_KEYBOARD | WL_SEAT_CAPABILITY_TOUCH)
#define DXWL_MIME_COUNT 16
#define DXWL_MIME_LEN 128
#define DXWL_FORMATS 4
#define DXWL_STATES_MAX 14
#define DXWL_SERIALS_MAX 16
#define DXWL_OUTPUT_MAX 16
#define DXWL_REFRESH_MHZ 60000
#define DXWL_SCALE_DEFAULT 120
#define DXWL_DECORATION_SERVER 1
#define DXWL_DECORATION_CLIENT 2
#define DXWL_DAMAGE_MAX 64
#define DXWL_POPUP_EDGE_NONE 0
#define DXWL_POPUP_EDGE_TOP 1
#define DXWL_POPUP_EDGE_BOTTOM 2
#define DXWL_POPUP_EDGE_LEFT 3
#define DXWL_POPUP_EDGE_RIGHT 4
#define DXWL_POPUP_ADJUST_SLIDE_X 1u
#define DXWL_POPUP_ADJUST_SLIDE_Y 2u
#define DXWL_POPUP_ADJUST_FLIP_X 4u
#define DXWL_POPUP_ADJUST_FLIP_Y 8u
#define DXWL_POPUP_ADJUST_RESIZE_X 16u
#define DXWL_POPUP_ADJUST_RESIZE_Y 32u
#define DXWL_TEXT_INPUT_MAX 1024
#define DXWL_DRM_FORMAT_ARGB8888 0x34325241u
#define DXWL_DRM_FORMAT_XRGB8888 0x34325258u
#define DXWL_DRM_FORMAT_ABGR8888 0x34324241u
#define DXWL_DRM_FORMAT_XBGR8888 0x34324258u
#define DXWL_DRM_FORMAT_XRGB2101010 0x30335258u
#define DXWL_DRM_FORMAT_ABGR2101010 0x30334241u
#define DXWL_DRM_FORMAT_XBGR2101010 0x30334258u
#define DXWL_DRM_FORMAT_NV12 0x3231564eu
#define DXWL_DRM_FORMAT_P010 0x30313050u
#define DXWL_DRM_MOD_LINEAR 0ULL
#define DXWL_DRM_MOD_INVALID 0x00ffffffffffffffULL
#define DXWL_DMABUF_FORMATS 16
#define DXWL_DMABUF_MODIFIERS 16
#define DXWL_DMABUF_PLANES 4
#include "internal_types.h"
#include "internal_types_input.h"
#include "internal_types_data.h"
#include "internal_host.h"
#include "internal_protocol.h"
#define UNLINK_NODE(head, type, node)                                                                                  \
    do {                                                                                                               \
        type **link = &(head);                                                                                         \
        while (*link != NULL && *link != (node))                                                                       \
            link = &(*link)->next;                                                                                     \
        if (*link != NULL)                                                                                             \
            *link = (node)->next;                                                                                      \
    } while (0)
#include "internal_helpers.h"
#include "internal_handlers.h"
#endif
