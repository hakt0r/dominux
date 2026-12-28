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


struct dxwl_sink {
    dxwl_event_cb cb;
    void *user;
};

struct dxwl_client {
    int32_t id;
    struct wl_client *client;
    struct wl_listener destroy;
    struct dxwl_client *next;
};

struct dxwl_pool {
    struct wl_resource *resource;
    void *data;
    size_t size;
    int fd;
    int references;
    struct dxwl_pool *next;
};

struct dxwl_plane {
    int32_t fd;
    uint32_t offset;
    uint32_t stride;
    uint64_t modifier;
};

struct dxwl_buffer {
    int32_t id;
    struct wl_resource *resource;
    struct dxwl_pool *pool;
    size_t offset;
    uint32_t width, height, stride, format;
    struct dxwl_plane planes[DXWL_DMABUF_PLANES];
    int plane_count;
    int sync_release_fd;
    uint64_t sync_release_point;
    int failed;
    int references;
    struct dxwl_buffer *next;
};

struct dxwl_icon_buffer {
    int32_t buffer;
    int32_t width, height;
    int32_t scale;
    uint32_t stride, format;
    struct dxwl_icon_buffer *next;
};

struct dxwl_icon_snapshot {
    char name[DXWL_NAME_MAX];
    struct dxwl_icon_buffer *buffers;
};

struct dxwl_params {
    struct dxwl_plane planes[DXWL_DMABUF_PLANES];
    uint32_t seen;
    int consumed;
};

struct dxwl_dmabuf_format_entry {
    uint32_t format;
    uint32_t pad;
    uint64_t modifier;
};

struct dxwl_rect {
    int32_t x, y, width, height;
};

struct dxwl_region {
    struct wl_resource *resource;
    struct dxwl_rect *rects;
    int count;
    int capacity;
};

struct dxwl_region_state {
    struct dxwl_rect *rects;
    int count;
    int capacity;
    int present;
};

struct dxwl_positioner {
    int32_t anchor_x, anchor_y;
    int32_t anchor_width, anchor_height;
    int32_t width, height;
    int32_t offset_x, offset_y;
    uint32_t anchor, gravity, constraint;
    int reactive;
    int32_t parent_width, parent_height;
    uint32_t parent_configure;
};

struct dxwl_callback {
    int32_t id;
    struct wl_resource *resource;
    int32_t surface;
    struct dxwl_callback *next;
};

struct dxwl_presentation_feedback {
    int32_t id;
    struct wl_client *client;
    struct wl_resource *resource;
    int32_t surface;
    struct dxwl_presentation_feedback *next;
};

struct dxwl_surface {
    int32_t id;
    struct wl_client *client;
    int32_t client_id;
    struct wl_resource *resource;
    struct wl_resource *xdg_surface;
    struct wl_resource *toplevel;
    struct wl_resource *subsurface;
    struct wl_resource *popup;
    struct wl_resource *viewport;
    struct wl_resource *fractional_scale;
    struct wl_resource *decoration;
    struct wl_resource *layer_surface;
    int32_t parent;
    int32_t transient_parent;
    int32_t popup_parent;
    int32_t popup_x, popup_y;
    uint32_t popup_width, popup_height;
    int32_t sub_x, sub_y;
    int32_t scale;
    int32_t decoration_mode;
    int popup_done;
    int popup_grabbed;
    int popup_grab_seat;
    int32_t pending_buffer;
    int32_t current_buffer;
    int32_t pending_attach_x, pending_attach_y;
    int32_t pending_offset_x, pending_offset_y;
    int32_t current_offset_x, current_offset_y;
    int pending_offset_set;
    int32_t pending_buffer_scale, current_buffer_scale;
    uint32_t pending_buffer_transform, current_buffer_transform;
    int32_t pending_view_src_x, pending_view_src_y;
    int32_t pending_view_src_width, pending_view_src_height;
    int32_t current_view_src_x, current_view_src_y;
    int32_t current_view_src_width, current_view_src_height;
    int pending_view_src_set, current_view_src_set;
    int pending_view_dst_width, pending_view_dst_height;
    int current_view_dst_width, current_view_dst_height;
    int pending_view_dst_set, current_view_dst_set;
    int view_dirty;
    struct dxwl_rect pending_damage[DXWL_DAMAGE_MAX];
    int pending_damage_count;
    struct dxwl_rect pending_damage_buffer[DXWL_DAMAGE_MAX];
    int pending_damage_buffer_count;
    struct dxwl_region_state pending_input;
    struct dxwl_region_state current_input;
    struct dxwl_region_state pending_opaque;
    struct dxwl_region_state current_opaque;
    int32_t entered_outputs[DXWL_OUTPUT_MAX];
    int entered_output_count;
    uint32_t configure_serials[DXWL_SERIALS_MAX];
    int configure_serial_count;
    int32_t geometry_x, geometry_y, geometry_width, geometry_height;
    int geometry_pending, geometry_set;
    int closing;
    int64_t close_deadline_ms;
    int cursor_role;
    int dead;
    struct dxwl_icon_snapshot icon_pending;
    struct dxwl_icon_snapshot icon_current;
    int icon_pending_set;
    struct wl_resource *input_popup;
    struct wl_resource *input_panel;
    struct dxwl_surface *next;
};

struct dxwl_keyboard {
    struct wl_resource *resource;
    struct dxwl_keyboard *next;
};

struct dxwl_pointer {
    struct wl_resource *resource;
    struct dxwl_pointer *next;
};

struct dxwl_output;

struct dxwl_output_resource {
    struct wl_resource *resource;
    struct dxwl_output *output;
    struct dxwl_output_resource *next;
};

struct dxwl_xdg_output {
    struct wl_resource *resource;
    struct wl_client *client;
    struct dxwl_output *output;
    struct dxwl_xdg_output *next;
};

struct dxwl_output {
    int32_t id;
    int32_t x, y;
    int32_t width, height;
    int32_t logical_x, logical_y;
    int32_t logical_width, logical_height;
    int32_t physical_width, physical_height;
    int32_t refresh_mhz;
    int32_t scale;
    uint32_t transform;
    int active;
    int pristine;
    int logical_set;
    struct wl_global *global;
    struct dxwl_output_resource *resources;
    char name[DXWL_NAME_MAX];
    char description[DXWL_NAME_MAX * 2];
    char make[DXWL_NAME_MAX];
    char model[DXWL_NAME_MAX];
    struct dxwl_output *next;
};

#define DXWL_TOUCH_MAX 16

struct dxwl_seat_resource {
    struct wl_resource *resource;
    struct dxwl_seat_resource *next;
};

struct dxwl_touch {
    struct wl_resource *resource;
    struct wl_client *client;
    struct dxwl_touch *next;
};

struct dxwl_touch_point {
    int active;
    int32_t id;
    int32_t surface;
    int32_t client_id;
};

struct dxwl_seat {
    int32_t id;
    struct dxwl_keyboard *keyboards;
    struct dxwl_pointer *pointers;
    struct dxwl_seat_resource *resources;
    struct dxwl_touch *touches;
    uint32_t caps;
    struct dxwl_touch_point touch_points[DXWL_TOUCH_MAX];
    int32_t touch_frame_clients[DXWL_TOUCH_MAX];
    int touch_frame_count;
    int32_t keyboard_focus;
    int32_t pointer_focus;
    int32_t keyboard_focus_surface;
    int32_t pointer_focus_surface;
    int32_t pointer_x;
    int32_t pointer_y;
    int32_t repeat_rate;
    int32_t repeat_delay;
    int has_repeat_info;
    char *keymap;
    size_t keymap_len;
};

struct dxwl_text_input {
    int32_t id;
    struct wl_resource *resource;
    struct wl_client *client;
    int32_t client_id;
    int32_t seat;
    int32_t focused_surface;
    uint32_t commit_count;
    int enabled;
    uint32_t hint, purpose;
    int has_surrounding;
    int32_t cursor, anchor;
    int cause;
    char surrounding[DXWL_TEXT_INPUT_MAX];
    int has_cursor;
    int32_t cursor_x, cursor_y, cursor_width, cursor_height;
    int pending_enabled;
    int pending_enabled_set;
    int pending_has_surrounding;
    int32_t pending_cursor, pending_anchor;
    int pending_cause;
    int pending_cause_set;
    char pending_surrounding[DXWL_TEXT_INPUT_MAX];
    int pending_hint, pending_purpose;
    int pending_content_set;
    int pending_has_cursor;
    int32_t pending_cursor_x, pending_cursor_y, pending_cursor_width, pending_cursor_height;
    int pending_cursor_set;
    int32_t committed_cursor_x, committed_cursor_y, committed_cursor_width, committed_cursor_height;
    int committed_cursor_set;
    struct dxwl_text_input *next;
};

struct dxwl_input_method {
    int32_t id;
    struct wl_resource *resource;
    struct wl_client *client;
    int32_t client_id;
    int active;
    int unavailable;
    uint32_t done_count;
    char pending_commit[DXWL_TEXT_INPUT_MAX];
    int pending_commit_set;
    char pending_preedit[DXWL_TEXT_INPUT_MAX];
    int32_t pending_cursor_begin, pending_cursor_end;
    int pending_preedit_set;
    uint32_t pending_before, pending_after;
    int pending_delete_set;
    struct dxwl_input_method *next;
};

struct dxwl_ime_grab {
    int32_t id;
    struct wl_resource *resource;
    struct dxwl_input_method *method;
    struct dxwl_ime_grab *next;
};

struct dxwl_input_popup {
    int32_t id;
    struct wl_resource *resource;
    struct dxwl_input_method *method;
    struct wl_resource *surface;
    struct dxwl_input_popup *next;
};

struct dxwl_input_panel {
    int32_t id;
    struct wl_resource *resource;
    int32_t surface;
    int32_t output;
    uint32_t position;
    struct dxwl_input_panel *next;
};

struct dxwl_virtual_keyboard {
    int32_t id;
    struct wl_resource *resource;
    struct dxwl_virtual_keyboard *next;
};

struct dxwl_activation_token {
    int32_t id;
    struct wl_resource *resource;
    struct wl_client *client;
    uint32_t serial;
    int32_t seat;
    int32_t surface;
    char app_id[DXWL_NAME_MAX];
    int committed;
    struct dxwl_activation_token *next;
};

struct dxwl_toplevel_icon {
    int32_t id;
    struct wl_resource *resource;
    struct wl_client *client;
    char name[DXWL_NAME_MAX];
    struct dxwl_icon_buffer *buffers;
    int immutable;
    struct dxwl_toplevel_icon *next;
};

struct dxwl_idle_inhibitor {
    int32_t id;
    struct wl_resource *resource;
    int32_t surface;
    struct dxwl_idle_inhibitor *next;
};

struct dxwl_idle_notification {
    int32_t id;
    struct wl_resource *resource;
    uint32_t timeout;
    int kind;
    struct dxwl_idle_notification *next;
};

struct dxwl_constraint {
    int32_t id;
    struct wl_resource *resource;
    struct wl_client *client;
    int32_t surface;
    int32_t kind;
    uint32_t lifetime;
    int active;
    int defunct;
    struct dxwl_rect *region;
    int region_count;
    int region_set;
    int32_t hint_x;
    int32_t hint_y;
    int hint_set;
    struct dxwl_constraint *next;
};

struct dxwl_relative_pointer {
    int32_t id;
    struct wl_resource *resource;
    struct wl_client *client;
    int32_t pointer_id;
    struct dxwl_relative_pointer *next;
};

struct dxwl_gesture {
    int32_t id;
    struct wl_resource *resource;
    struct wl_client *client;
    int32_t pointer_id;
    int kind;
    struct dxwl_gesture *next;
};

#define DXWL_GESTURE_SWIPE 1
#define DXWL_GESTURE_PINCH 2
#define DXWL_GESTURE_HOLD 3

struct dxwl_syncobj_timeline {
    int32_t id;
    struct wl_resource *resource;
    struct wl_client *client;
    int fd;
    struct dxwl_syncobj_timeline *next;
};

struct dxwl_syncobj_surface {
    int32_t id;
    struct wl_resource *resource;
    struct wl_client *client;
    int32_t surface;
    int pending_acquire_set;
    int pending_acquire_timeline;
    int pending_acquire_fd;
    uint64_t pending_acquire_point;
    int pending_release_set;
    int pending_release_timeline;
    int pending_release_fd;
    uint64_t pending_release_point;
    struct dxwl_syncobj_surface *next;
};

struct dxwl_data_source {
    int32_t id;
    int32_t seat;
    int host;
    int primary;
    int gtk;
    int used;
    uint32_t dnd_actions;
    struct wl_client *client;
    struct wl_resource *resource;
    char mimes[DXWL_MIME_COUNT][DXWL_MIME_LEN];
    int mime_count;
    struct dxwl_data_source *next;
};

struct dxwl_data_offer {
    int32_t id;
    int32_t source;
    int primary;
    int gtk;
    int target;
    int32_t drag_id;
    uint32_t dnd_actions;
    uint32_t preferred_action;
    uint32_t action;
    int accepted;
    char accepted_mime[DXWL_MIME_LEN];
    struct wl_client *client;
    struct wl_resource *resource;
    struct wl_resource *device;
    struct dxwl_data_offer *next;
};

struct dxwl_data_device {
    struct wl_client *client;
    struct wl_resource *resource;
    struct dxwl_data_device *next;
};

struct dxwl_primary_device {
    struct wl_client *client;
    struct wl_resource *resource;
    int gtk;
    struct dxwl_primary_device *next;
};

struct dxwl_data_token {
    int32_t token;
    int32_t client_id;
    int32_t source_id;
    int primary;
    int fd;
    unsigned char *data;
    size_t length;
    size_t offset;
    int complete;
    struct dxwl_data_token *next;
};

struct dxwl_drag {
    int32_t id;
    int32_t source_id;
    int32_t origin;
    int32_t icon;
    uint32_t serial;
    uint32_t actions;
    uint32_t preferred;
    uint32_t action;
    int32_t surface;
    int32_t target_offer;
    int32_t hover_surface;
    int32_t device_id;
    uint32_t serial_enter;
    char mimes[DXWL_MIME_COUNT][DXWL_MIME_LEN];
    int mime_count;
    struct dxwl_drag *next;
};

struct dxwl_capture_source {
    int32_t id;
    int32_t kind;
    int32_t source_id;
    int gtk;
    struct wl_resource *resource;
    struct dxwl_capture_source *next;
};

struct dxwl_capture_session {
    int32_t id;
    int32_t kind;
    int32_t source_id;
    uint32_t options;
    int stopped;
    struct wl_client *client;
    struct wl_resource *resource;
    struct dxwl_capture_session *next;
};

struct dxwl_capture_frame {
    int32_t id;
    int32_t session;
    int32_t buffer;
    uint32_t width;
    uint32_t height;
    int attached;
    int captured;
    struct wl_resource *resource;
    struct dxwl_capture_frame *next;
};

struct dxwl_screencopy_frame {
    int32_t id;
    int32_t output;
    int32_t overlay;
    int32_t buffer;
    uint32_t flags;
    struct wl_resource *resource;
    struct dxwl_screencopy_frame *next;
};

struct dxwl_layer_surface {
    int32_t id;
    int32_t surface_id;
    int32_t client_id;
    int32_t layer;
    int32_t output_id;
    uint32_t width;
    uint32_t height;
    uint32_t anchor;
    int32_t exclusive_zone;
    int32_t margin_top;
    int32_t margin_right;
    int32_t margin_bottom;
    int32_t margin_left;
    uint32_t keyboard;
    int mapped;
    struct dxwl_surface *surface_ref;
    struct wl_resource *resource;
    struct dxwl_layer_surface *next;
};

struct dxwl_pending_fd {
    int fd;
    struct dxwl_pending_fd *next;
};

struct dxwl_event_chunk {
    dxwl_event events[DXWL_EVENT_CHUNK];
    struct dxwl_event_chunk *next;
};

struct dxwl_host {
    struct dxwl_sink sink;
    struct wl_display *display;
    struct wl_event_loop *loop;
    struct wl_listener client_created;
    char socket_path[DXWL_PATH_MAX];
    struct dxwl_client *clients;
    struct dxwl_surface *surfaces;
    struct dxwl_buffer *buffers;
    struct dxwl_pool *pools;
    struct dxwl_callback *callbacks;
    struct dxwl_presentation_feedback *feedbacks;
    struct dxwl_output *outputs;
    struct dxwl_output *retired_outputs;
    struct dxwl_xdg_output *xdg_outputs;
    struct dxwl_data_source *sources;
    struct dxwl_data_offer *offers;
    struct dxwl_data_device *devices;
    struct dxwl_primary_device *primary_devices;
    struct dxwl_data_token *tokens;
    struct dxwl_drag *drags;
    struct dxwl_capture_source *capture_sources;
    struct dxwl_capture_session *capture_sessions;
    struct dxwl_capture_frame *capture_frames;
    struct dxwl_screencopy_frame *screencopy_frames;
    struct dxwl_layer_surface *layer_surfaces;
    struct dxwl_text_input *text_inputs;
    struct dxwl_input_method *input_methods;
    struct dxwl_ime_grab *ime_grabs;
    struct dxwl_input_popup *input_popups;
    struct dxwl_input_panel *input_panels;
    struct dxwl_virtual_keyboard *virtual_keyboards;
    struct dxwl_activation_token *activation_tokens;
    struct dxwl_toplevel_icon *toplevel_icons;
    struct dxwl_idle_inhibitor *idle_inhibitors;
    struct dxwl_idle_notification *idle_notifications;
    struct dxwl_constraint *constraints;
    struct dxwl_relative_pointer *relative_pointers;
    struct dxwl_gesture *gestures;
    struct dxwl_syncobj_timeline *syncobj_timelines;
    struct dxwl_syncobj_surface *syncobj_surfaces;
    uint32_t dmabuf_formats[DXWL_DMABUF_FORMATS];
    uint32_t dmabuf_format_planes[DXWL_DMABUF_FORMATS];
    uint32_t dmabuf_format_count;
    uint64_t dmabuf_modifiers[DXWL_DMABUF_MODIFIERS];
    uint32_t dmabuf_modifier_count;
    uint64_t dmabuf_device;
    int32_t syncobj_device_fd;
    int32_t current_source;
    int32_t selection_offer;
    int32_t current_primary_source;
    int32_t primary_selection_offer;
    struct dxwl_event_chunk *event_head;
    struct dxwl_event_chunk *event_tail;
    int32_t event_head_index;
    int32_t event_tail_index;
    int32_t event_pending;
    int32_t events_dropped;
    struct dxwl_pending_fd *pending_fds;
    struct dxwl_pending_fd *pending_fds_tail;
    struct dxwl_seat seat;
    int32_t next_client;
    int32_t next_surface;
    int32_t next_buffer;
    int32_t next_callback;
    int32_t next_presentation;
    int32_t next_source;
    int32_t next_offer;
    int32_t next_token;
    int32_t next_text_input;
    int32_t next_input_method;
    int32_t next_ime_grab;
    int32_t next_input_popup;
    int32_t next_input_panel;
    int32_t next_virtual_keyboard;
    int32_t next_activation_token;
    int32_t next_toplevel_icon;
    int32_t next_idle_inhibitor;
    int32_t next_idle_notification;
    int32_t next_constraint;
    int32_t next_relative_pointer;
    int32_t next_gesture;
    int32_t next_syncobj_timeline;
    int32_t next_syncobj_surface;
    int32_t next_cursor_shape_device;
    int32_t next_capture_source;
    int32_t next_capture_session;
    int32_t next_capture_frame;
    int32_t next_screencopy_frame;
    int32_t next_layer_surface;
    int32_t screen_width;
    int32_t screen_height;
    char error_text[DXWL_TEXT];
};


extern struct dxwl_host host;

extern const struct wl_interface dxwl_activation_token_v1_interface;
extern const struct wl_interface dxwl_activation_v1_interface;
extern const struct wl_interface dxwl_primary_selection_device_manager_interface;
extern const struct wl_interface dxwl_primary_selection_device_interface;
extern const struct wl_interface dxwl_primary_selection_offer_interface;
extern const struct wl_interface dxwl_primary_selection_source_interface;
extern const struct wl_interface dxwl_gtk_primary_selection_device_manager_interface;
extern const struct wl_interface dxwl_gtk_primary_selection_device_interface;
extern const struct wl_interface dxwl_gtk_primary_selection_offer_interface;
extern const struct wl_interface dxwl_gtk_primary_selection_source_interface;
extern const struct wl_interface dxwl_cursor_shape_manager_v1_interface;
extern const struct wl_interface dxwl_cursor_shape_device_v1_interface;
extern const struct wl_interface dxwl_capture_source_interface;
extern const struct wl_interface dxwl_output_capture_source_manager_interface;
extern const struct wl_interface dxwl_foreign_capture_source_manager_interface;
extern const struct wl_interface dxwl_capture_manager_interface;
extern const struct wl_interface dxwl_capture_session_interface;
extern const struct wl_interface dxwl_capture_frame_interface;
extern const struct wl_interface dxwl_capture_cursor_session_interface;
extern const struct wl_interface dxwl_layer_shell_interface;
extern const struct wl_interface dxwl_layer_surface_interface;
extern const struct wl_interface dxwl_screencopy_manager_interface;
extern const struct wl_interface dxwl_screencopy_frame_interface;
extern const struct wl_interface dxwl_confined_pointer_v1_interface;
extern const struct wl_interface dxwl_ext_idle_notification_v1_interface;
extern const struct wl_interface dxwl_ext_idle_notifier_v1_interface;
extern const struct wl_interface dxwl_idle_inhibit_manager_v1_interface;
extern const struct wl_interface dxwl_idle_inhibitor_v1_interface;
extern const struct wl_interface dxwl_input_method_keyboard_grab_v2_interface;
extern const struct wl_interface dxwl_input_method_manager_v2_interface;
extern const struct wl_interface dxwl_input_method_v2_interface;
extern const struct wl_interface dxwl_input_panel_surface_v1_interface;
extern const struct wl_interface dxwl_input_panel_v1_interface;
extern const struct wl_interface dxwl_input_popup_surface_v2_interface;
extern const struct wl_interface dxwl_linux_drm_syncobj_manager_v1_interface;
extern const struct wl_interface dxwl_linux_drm_syncobj_surface_v1_interface;
extern const struct wl_interface dxwl_linux_drm_syncobj_timeline_v1_interface;
extern const struct wl_interface dxwl_locked_pointer_v1_interface;
extern const struct wl_interface dxwl_pointer_constraints_v1_interface;
extern const struct wl_interface dxwl_pointer_gesture_hold_v1_interface;
extern const struct wl_interface dxwl_pointer_gesture_pinch_v1_interface;
extern const struct wl_interface dxwl_pointer_gesture_swipe_v1_interface;
extern const struct wl_interface dxwl_pointer_gestures_v1_interface;
extern const struct wl_interface dxwl_presentation_feedback_interface;
extern const struct wl_interface dxwl_relative_pointer_manager_v1_interface;
extern const struct wl_interface dxwl_relative_pointer_v1_interface;
extern const struct wl_interface dxwl_text_input_manager_v3_interface;
extern const struct wl_interface dxwl_text_input_v3_interface;
extern const struct wl_interface dxwl_toplevel_icon_manager_v1_interface;
extern const struct wl_interface dxwl_toplevel_icon_v1_interface;
extern const struct wl_interface dxwl_touch_interface;
extern const struct wl_interface dxwl_virtual_keyboard_manager_v1_interface;
extern const struct wl_interface dxwl_virtual_keyboard_v1_interface;
extern const struct wl_interface dxwl_xdg_output_interface;
extern const struct wl_interface dxwl_xdg_output_manager_interface;
extern const struct wl_interface wp_presentation_interface;

void activation_activate(struct wl_client *client, struct wl_resource *resource, const char *token, struct wl_resource *surface_resource);
void activation_destroy(struct wl_client *client, struct wl_resource *resource);
void activation_get_token(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void activation_token_commit(struct wl_client *client, struct wl_resource *resource);
void activation_token_destroy(struct wl_client *client, struct wl_resource *resource);
void activation_token_destroyed(struct wl_resource *resource);
void activation_token_set_app_id(struct wl_client *client, struct wl_resource *resource, const char *app_id);
void activation_token_set_serial(struct wl_client *client, struct wl_resource *resource, uint32_t serial, struct wl_resource *seat);
void activation_token_set_surface(struct wl_client *client, struct wl_resource *resource, struct wl_resource *surface_resource);
void add_globals(void);
void add_region_rect(struct dxwl_region *region, int32_t x, int32_t y, int32_t width, int32_t height);
int32_t adjust_axis(int32_t position, int32_t *size, int32_t anchor, uint32_t gravity, uint32_t constraint, int horizontal, int32_t bounds);
int anchor_edge(uint32_t value, int horizontal, int default_value);
int32_t anchor_point(int32_t start, int32_t length, uint32_t anchor, int horizontal);
int any_ime_grab(void);
void apply_pending_surface_state(struct dxwl_surface *surface);
void bind_activation(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_primary_selection_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_gtk_primary_selection_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_cursor_shape_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_capture_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_capture_source_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_foreign_capture_source_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_layer_shell(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_screencopy_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_compositor(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_data_device_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_decoration(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_dmabuf(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_fractional_scale(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_idle_inhibit_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_idle_notifier(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_input_method_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_input_panel(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_output(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_pointer_constraints(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_pointer_gestures(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_presentation(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_relative_pointer_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_seat(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_shm(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_subcompositor(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_syncobj_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_text_input_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_toplevel_icon_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_viewporter(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_virtual_keyboard_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_wm_base(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void bind_xdg_output_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id);
void broadcast_selection(void);
void buffer_destroy(struct wl_client *client, struct wl_resource *resource);
void buffer_destroyed(struct wl_resource *resource);
extern const struct wl_buffer_interface buffer_implementation;
void callback_destroyed(struct wl_resource *resource);
void clear_data_state(void);
void clear_m5_state(void);
void clear_icon_list(struct dxwl_icon_buffer *list);
void clear_m3_state(void);
void clear_m4_state(void);
void clear_outputs(void);
void clear_surface_focus(struct dxwl_surface *surface);
void client_created(struct wl_listener *listener, void *data);
void client_destroyed(struct wl_listener *listener, void *data);
int32_t client_id_for(struct wl_client *client);
void close_dmabuf_planes(struct dxwl_buffer *buffer);
void close_toplevel(struct wl_resource *resource);
void close_xdg_surface(struct wl_resource *resource);
void compositor_create_region(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void compositor_create_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void constraint_create(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface_resource, struct wl_resource *pointer_resource, struct wl_resource *region_resource, uint32_t lifetime, int kind);
void constraint_destroy_request(struct wl_client *client, struct wl_resource *resource);
void constraint_hint_request(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y);
void constraint_pointer_leave(int32_t surface_id);
void constraint_region_copy(struct dxwl_constraint *constraint, struct wl_resource *region_resource);
void constraint_region_emit(struct dxwl_constraint *constraint);
void constraint_resource_destroyed(struct wl_resource *resource);
void constraint_send_state(struct dxwl_constraint *constraint, int active);
void constraint_set_region_request(struct wl_client *client, struct wl_resource *resource, struct wl_resource *region_resource);
void constraint_surface_destroyed(int32_t surface_id);
void constraint_unlink_free(struct dxwl_constraint *constraint);
int copy_shm_rect(struct dxwl_buffer *buffer, int32_t x, int32_t y, int32_t width, int32_t height, uint8_t *dst, int32_t dst_stride);
void decoration_destroy(struct wl_client *client, struct wl_resource *resource);
void decoration_destroyed(struct wl_resource *resource);
void decoration_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void decoration_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *toplevel);
uint32_t decoration_protocol_mode(int32_t mode);
void decoration_set_mode(struct wl_client *client, struct wl_resource *resource, uint32_t mode);
void decoration_unset_mode(struct wl_client *client, struct wl_resource *resource);
void defer_close(int fd);
void destroy_surface_now(struct dxwl_surface *surface);
void detach_children(struct dxwl_surface *surface);
void detach_popups(struct dxwl_surface *surface);
void device_destroyed(struct wl_resource *resource);
void device_release(struct wl_client *client, struct wl_resource *resource);
void device_set_selection(struct wl_client *client, struct wl_resource *resource, struct wl_resource *source_resource, uint32_t serial);
void device_start_drag(struct wl_client *client, struct wl_resource *resource, struct wl_resource *source, struct wl_resource *origin, struct wl_resource *icon, uint32_t serial);
int dmabuf_add_format_entry(uint32_t format);
int dmabuf_add_modifier_entry(uint64_t modifier);
void dmabuf_buffer_init_fds(struct dxwl_buffer *buffer);
struct dxwl_buffer *dmabuf_buffer_new(struct wl_client *client, struct wl_resource *resource, struct dxwl_params *params, uint32_t id, int32_t width, int32_t height, uint32_t format);
void dmabuf_create_params(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void dmabuf_destroy(struct wl_client *client, struct wl_resource *resource);
struct dxwl_buffer *dmabuf_failed_buffer(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t width, int32_t height, uint32_t format);
void dmabuf_feedback_destroy(struct wl_client *client, struct wl_resource *resource);
uint32_t dmabuf_format_planes(uint32_t format);
void dmabuf_get_default_feedback(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void dmabuf_get_surface_feedback(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface_resource);
int dmabuf_modifier_supported(uint64_t modifier);
uint32_t dmabuf_planes_for(uint32_t format);
void dmabuf_reset_formats(void);
void drop_offers_of(int32_t source_id);
void drop_pool_reference(struct dxwl_pool *pool);
void drop_surface_roles(struct dxwl_surface *surface);
void emit_buffer(int32_t type, int32_t surface, struct dxwl_buffer *buffer, int32_t offset_x, int32_t offset_y);
void emit_damage_state(struct dxwl_surface *surface);
void emit_event(int32_t type, int32_t a, int32_t b);
void emit_event4(int32_t type, int32_t a, int32_t b, int32_t c, int32_t d);
void emit_mime_event(int32_t type, int32_t a, int32_t b, const char *text);
void emit_record(dxwl_event *event);
void layer_surface_commit(struct dxwl_surface *surface, int32_t attached);
void layer_surface_surface_destroyed(struct dxwl_surface *surface);
void emit_region_state(struct dxwl_surface *surface, int kind, const struct dxwl_region_state *state);
void emit_size_event(struct dxwl_surface *surface, int type, int32_t width, int32_t height);
void emit_text(int32_t type, int32_t a, const char *text);
void emit_window_action(struct dxwl_surface *surface, int action, int arg, int arg2);
struct dxwl_output *ensure_output(int32_t id);
void expire_closing_surfaces(void);
void feedback_destroyed(struct wl_resource *resource);
struct dxwl_buffer *find_buffer(int32_t id);
struct dxwl_callback *find_callback(int32_t id);
struct dxwl_constraint *find_constraint(int32_t id);
struct dxwl_presentation_feedback *find_feedback(int32_t id);
int find_idle_notification(int32_t id, struct dxwl_idle_notification **out);
struct dxwl_input_method *find_input_method(int32_t id);
struct dxwl_data_offer *find_offer(int32_t id);
struct dxwl_output *find_output(int32_t id);
struct dxwl_data_source *find_source(int32_t id);
struct dxwl_surface *find_surface(int32_t id);
struct dxwl_text_input *find_text_input(int32_t id);
struct dxwl_data_token *find_token(int32_t token);
struct dxwl_output *first_primary_output(void);
void flush_pending_fds(void);
void fractional_scale_destroy(struct wl_client *client, struct wl_resource *resource);
void fractional_scale_destroyed(struct wl_resource *resource);
void fractional_scale_get(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface_resource);
void fractional_scale_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void free_event_queue(void);
void free_offer(struct dxwl_data_offer *offer);
int gesture_begin(int32_t seat_id, uint32_t time_ms, int32_t fingers, int kind);
void gesture_create(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *pointer, int kind);
void gesture_destroy(struct wl_client *client, struct wl_resource *resource);
void gesture_destroyed(struct wl_resource *resource);
int gesture_end(int32_t seat_id, uint32_t time_ms, int32_t cancelled, int kind);
struct dxwl_surface *gesture_focus_surface(int32_t seat_id);
int gesture_update(int32_t seat_id, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed, int32_t scale_fixed, int32_t rotation_fixed, int kind);
void gestures_get_hold(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *pointer);
void gestures_get_pinch(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *pointer);
void gestures_get_swipe(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *pointer);
void gestures_release(struct wl_client *client, struct wl_resource *resource);
int gravity_edge(uint32_t value, int horizontal, int default_value);
int32_t gravity_position(int32_t anchor, int32_t size, uint32_t gravity, int horizontal);
void host_reset(void);
struct dxwl_icon_buffer *icon_buffers_copy(struct dxwl_icon_buffer *src);
void icon_buffers_release(struct dxwl_icon_buffer *list);
void icon_manager_create_icon(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void icon_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void icon_manager_set_icon(struct wl_client *client, struct wl_resource *resource, struct wl_resource *toplevel, struct wl_resource *icon_resource);
void icon_snapshot_clear(struct dxwl_icon_snapshot *snapshot);
void idle_inhibit_manager_create(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface_resource);
void idle_inhibit_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void idle_inhibitor_destroy(struct wl_client *client, struct wl_resource *resource);
void idle_inhibitor_destroyed(struct wl_resource *resource);
void idle_notification_destroy(struct wl_client *client, struct wl_resource *resource);
void idle_notification_destroyed(struct wl_resource *resource);
void idle_notifier_create(struct wl_client *client, struct wl_resource *resource, uint32_t id, uint32_t timeout, int kind);
void idle_notifier_destroy(struct wl_client *client, struct wl_resource *resource);
void idle_notifier_get(struct wl_client *client, struct wl_resource *resource, uint32_t id, uint32_t timeout, struct wl_resource *seat);
void idle_notifier_get_input(struct wl_client *client, struct wl_resource *resource, uint32_t id, uint32_t timeout, struct wl_resource *seat);
void ime_grab_send_keymap(struct dxwl_ime_grab *grab);
void ime_grab_send_repeat(struct dxwl_ime_grab *grab);
void input_method_clear_pending(struct dxwl_input_method *method);
void input_method_commit(struct wl_client *client, struct wl_resource *resource, uint32_t serial);
void input_method_commit_string(struct wl_client *client, struct wl_resource *resource, const char *text);
void input_method_delete_surrounding_text(struct wl_client *client, struct wl_resource *resource, uint32_t before_length, uint32_t after_length);
void input_method_destroy(struct wl_client *client, struct wl_resource *resource);
void input_method_destroyed(struct wl_resource *resource);
void input_method_get_popup(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface_resource);
void input_method_grab_destroyed(struct wl_resource *resource);
void input_method_grab_keyboard(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void input_method_grab_release(struct wl_client *client, struct wl_resource *resource);
void input_method_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void input_method_manager_get(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat, uint32_t id);
void input_method_send_keymap(struct wl_resource *resource);
void input_method_set_preedit_string(struct wl_client *client, struct wl_resource *resource, const char *text, int32_t cursor_begin, int32_t cursor_end);
void input_method_unavailable(struct dxwl_input_method *method);
void input_panel_destroyed(struct wl_resource *resource);
void input_panel_get_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface_resource);
void input_panel_set_overlay(struct wl_client *client, struct wl_resource *resource);
void input_panel_set_toplevel(struct wl_client *client, struct wl_resource *resource, struct wl_resource *output_resource, uint32_t position);
void input_popup_destroy(struct wl_client *client, struct wl_resource *resource);
void input_popup_destroyed(struct wl_resource *resource);
void keyboard_destroyed(struct wl_resource *resource);
void keyboard_release(struct wl_client *client, struct wl_resource *resource);
void manager_create_data_source(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void manager_get_data_device(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *seat_resource);
void manager_release(struct wl_client *client, struct wl_resource *resource);
struct dxwl_output *new_output_record(int32_t id);
dxwl_event *next_event_slot(void);
int64_t now_ms(void);
void offer_accept(struct wl_client *client, struct wl_resource *resource, uint32_t serial, const char *mime_type);
void offer_destroy_request(struct wl_client *client, struct wl_resource *resource);
void offer_destroyed(struct wl_resource *resource);
void offer_finish(struct wl_client *client, struct wl_resource *resource);
struct dxwl_data_offer *offer_new(struct wl_client *client, struct wl_resource *device, int32_t source_id);
void offer_receive(struct wl_client *client, struct wl_resource *resource, const char *mime_type, int32_t fd);
void offer_set_actions(struct wl_client *client, struct wl_resource *resource, uint32_t dnd_actions, uint32_t preferred_action);
void output_destroyed(struct wl_resource *resource);
void output_logical_geometry(struct dxwl_output *output, int32_t *x, int32_t *y, int32_t *width, int32_t *height);
void output_release(struct wl_client *client, struct wl_resource *resource);
struct wl_resource *output_resource_for(struct wl_client *client, int32_t output_id);
void output_screen_bounds(int32_t *width, int32_t *height);
void params_add(struct wl_client *client, struct wl_resource *resource, int32_t fd, uint32_t plane_idx, uint32_t offset, uint32_t stride, uint32_t modifier_hi, uint32_t modifier_lo);
void params_create(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height, uint32_t format, uint32_t flags);
void params_create_immed(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t width, int32_t height, uint32_t format, uint32_t flags);
void params_destroy(struct wl_client *client, struct wl_resource *resource);
void params_destroyed(struct wl_resource *resource);
struct dxwl_params *params_of(struct wl_resource *resource);
uint64_t parse_u64_token(const char *text, int *ok);
void place_popup(struct dxwl_surface *surface, struct dxwl_positioner *positioner);
void pointer_constraints_confine(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface, struct wl_resource *pointer, struct wl_resource *region, uint32_t lifetime);
void pointer_constraints_destroy(struct wl_client *client, struct wl_resource *resource);
void pointer_constraints_lock(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface, struct wl_resource *pointer, struct wl_resource *region, uint32_t lifetime);
void pointer_destroyed(struct wl_resource *resource);
void pointer_release(struct wl_client *client, struct wl_resource *resource);
int pointer_resource_valid(struct wl_client *client, struct wl_resource *pointer);
void pointer_set_cursor(struct wl_client *client, struct wl_resource *resource, uint32_t serial, struct wl_resource *surface_resource, int32_t x, int32_t y);
void pool_create_buffer(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t offset, int32_t width, int32_t height, int32_t stride, uint32_t format);
void pool_destroy(struct wl_client *client, struct wl_resource *resource);
void pool_destroyed(struct wl_resource *resource);
void pool_resize(struct wl_client *client, struct wl_resource *resource, int32_t size);
void popup_closed(struct dxwl_surface *surface);
void popup_destroy(struct wl_client *client, struct wl_resource *resource);
void popup_destroyed(struct wl_resource *resource);
void popup_grab(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat, uint32_t serial);
extern const struct xdg_popup_interface popup_implementation;
void popup_reposition(struct wl_client *client, struct wl_resource *resource, struct wl_resource *positioner, uint32_t token);
void positioner_destroy(struct wl_client *client, struct wl_resource *resource);
void positioner_destroyed(struct wl_resource *resource);
extern const struct xdg_positioner_interface positioner_implementation;
void positioner_set_anchor(struct wl_client *client, struct wl_resource *resource, uint32_t anchor);
void positioner_set_anchor_rect(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width, int32_t height);
void positioner_set_constraint_adjustment(struct wl_client *client, struct wl_resource *resource, uint32_t constraint_adjustment);
void positioner_set_gravity(struct wl_client *client, struct wl_resource *resource, uint32_t gravity);
void positioner_set_offset(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y);
void positioner_set_parent_configure(struct wl_client *client, struct wl_resource *resource, uint32_t serial);
void positioner_set_parent_size(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height);
void positioner_set_reactive(struct wl_client *client, struct wl_resource *resource);
void positioner_set_size(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height);
int post_client_fd(int fd, int *out);
void post_error(struct wl_resource *resource, uint32_t code, const char *message);
void presentation_destroy(struct wl_client *client, struct wl_resource *resource);
void presentation_feedback(struct wl_client *client, struct wl_resource *resource, struct wl_resource *surface_resource, uint32_t id);
void push_state(struct wl_array *states, int32_t *slots, size_t *used, int32_t state);
void queue_event_ack(int32_t count);
void refresh_output_preferred(struct dxwl_output *output);
void region_add(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width, int32_t height);
void region_destroy(struct wl_client *client, struct wl_resource *resource);
void region_destroyed(struct wl_resource *resource);
void region_state_clear(struct dxwl_region_state *state);
void region_state_copy(struct dxwl_region_state *dst, const struct dxwl_rect *rects, int count);
void region_subtract(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width, int32_t height);
void register_output_global(struct dxwl_output *output);
void relative_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void relative_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *pointer);
void relative_pointer_destroy(struct wl_client *client, struct wl_resource *resource);
void relative_pointer_destroyed(struct wl_resource *resource);
void release_buffer_reference(struct dxwl_buffer *buffer);
void release_output_list(struct dxwl_output *output);
int resource_matches_focus(struct wl_resource *resource, int32_t focus_id);
void seat_get_keyboard(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void seat_get_pointer(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void seat_get_touch(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void seat_release(struct wl_client *client, struct wl_resource *resource);
void seat_resource_destroyed(struct wl_resource *resource);
void send_decoration_configure(struct dxwl_surface *surface);
void send_dmabuf_feedback(struct wl_resource *resource);
void send_dmabuf_tranche(struct wl_resource *resource, struct wl_array *device_array, const uint16_t *indices, size_t count, uint32_t flags);
void send_keymap(struct dxwl_keyboard *keyboard);
void send_output_done(struct dxwl_output *output);
void send_output_fields(struct dxwl_output_resource *entry, int with_done);
void send_output_info(struct dxwl_output_resource *entry);
void send_output_update(struct dxwl_output *output);
void send_popup_configure(struct dxwl_surface *surface);
void send_selection_to_device(struct dxwl_data_device *device);
void send_surface_preferred(struct dxwl_surface *surface);
uint32_t send_xdg_configure(struct dxwl_surface *surface);
void send_xdg_output_info(struct dxwl_xdg_output *entry);
void send_xdg_output_update(struct dxwl_output *output);
void set_text(dxwl_event *event, const char *text);
void shm_create_pool(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t fd, int32_t size);
int shm_format_supported(uint32_t format);
void signal_syncobj_point(int timeline_fd, uint64_t point);
int source_add_mime(struct dxwl_data_source *source, const char *mime);
void source_add_mimes(struct dxwl_data_source *source, const char *text);
void source_destroy(struct wl_client *client, struct wl_resource *resource);
void source_destroyed(struct wl_resource *resource);
void source_join_mimes(struct dxwl_data_source *source, char *out, size_t size);
void source_offer(struct wl_client *client, struct wl_resource *resource, const char *mime);
void source_set_actions(struct wl_client *client, struct wl_resource *resource, uint32_t dnd_actions);
void subcompositor_destroy(struct wl_client *client, struct wl_resource *resource);
void subcompositor_get_subsurface(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface_resource, struct wl_resource *parent_resource);
void subsurface_destroy(struct wl_client *client, struct wl_resource *resource);
void subsurface_destroyed(struct wl_resource *resource);
void subsurface_desync(struct wl_client *client, struct wl_resource *resource);
void subsurface_place(struct wl_client *client, struct wl_resource *resource, struct wl_resource *sibling);
void subsurface_set_position(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y);
void subsurface_sync(struct wl_client *client, struct wl_resource *resource);
void surface_attach(struct wl_client *client, struct wl_resource *resource, struct wl_resource *buffer, int32_t x, int32_t y);
int32_t surface_client_id(struct dxwl_surface *surface);
void surface_commit(struct wl_client *client, struct wl_resource *resource);
void surface_commit_icon(struct dxwl_surface *surface);
void surface_damage(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width, int32_t height);
void surface_damage_buffer(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width, int32_t height);
void surface_destroy(struct wl_client *client, struct wl_resource *resource);
void surface_destroyed(struct wl_resource *resource);
void surface_frame(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void surface_free_region_states(struct dxwl_surface *surface);
void surface_leave_output(struct dxwl_surface *surface, struct dxwl_output *output);
void surface_offset(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y);
void surface_release_icon_state(struct dxwl_surface *surface);
void surface_release_input_roles(struct dxwl_surface *surface);
void surface_remember_serial(struct dxwl_surface *surface, uint32_t serial);
void surface_set_buffer_scale(struct wl_client *client, struct wl_resource *resource, int32_t scale);
void surface_set_buffer_transform(struct wl_client *client, struct wl_resource *resource, int32_t transform);
void surface_set_input_region(struct wl_client *client, struct wl_resource *resource, struct wl_resource *region_resource);
void surface_set_opaque_region(struct wl_client *client, struct wl_resource *resource, struct wl_resource *region_resource);
void syncobj_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void syncobj_manager_get_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface_resource);
void syncobj_manager_import(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t fd);
void syncobj_surface_close_pending(struct dxwl_syncobj_surface *entry);
void syncobj_surface_destroy(struct wl_client *client, struct wl_resource *resource);
void syncobj_surface_destroyed(int32_t surface_id);
void syncobj_surface_resource_destroyed(struct wl_resource *resource);
void syncobj_surface_set_acquire(struct wl_client *client, struct wl_resource *resource, struct wl_resource *timeline_resource, uint32_t point_hi, uint32_t point_lo);
void syncobj_surface_set_release(struct wl_client *client, struct wl_resource *resource, struct wl_resource *timeline_resource, uint32_t point_hi, uint32_t point_lo);
void syncobj_timeline_destroy(struct wl_client *client, struct wl_resource *resource);
void syncobj_timeline_destroyed(struct wl_resource *resource);
int syncobj_validate_commit(struct dxwl_surface *surface);
void text_input_apply_cursor(struct dxwl_text_input *ti, int32_t x, int32_t y, int32_t width, int32_t height);
void text_input_clear_current(struct dxwl_text_input *ti);
void text_input_clear_pending(struct dxwl_text_input *ti);
void text_input_commit(struct wl_client *client, struct wl_resource *resource);
void text_input_destroy(struct wl_client *client, struct wl_resource *resource);
void text_input_destroyed(struct wl_resource *resource);
void text_input_disable(struct wl_client *client, struct wl_resource *resource);
void text_input_emit_event(int32_t type, int32_t a, int32_t b, int32_t c, int32_t d, const char *text);
void text_input_enable(struct wl_client *client, struct wl_resource *resource);
void text_input_hide_input_panel(struct wl_client *client, struct wl_resource *resource);
void text_input_keymap_changed(void);
void text_input_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void text_input_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *seat);
void text_input_reset_state(struct dxwl_text_input *ti);
void text_input_send_popup_rects(int32_t x, int32_t y, int32_t width, int32_t height);
void text_input_set_available_actions(struct wl_client *client, struct wl_resource *resource, struct wl_array *available_actions);
void text_input_set_content_type(struct wl_client *client, struct wl_resource *resource, uint32_t hint, uint32_t purpose);
void text_input_set_cursor_rectangle(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width, int32_t height);
void text_input_set_surrounding_text(struct wl_client *client, struct wl_resource *resource, const char *text, int32_t cursor, int32_t anchor);
void text_input_set_text_change_cause(struct wl_client *client, struct wl_resource *resource, uint32_t cause);
void text_input_show_input_panel(struct wl_client *client, struct wl_resource *resource);
void text_input_surface_commit(struct dxwl_surface *surface);
void text_input_surface_destroyed(int32_t surface_id);
void text_input_surface_enter(struct dxwl_surface *surface);
void text_input_surface_leave(struct dxwl_surface *surface, int notify_surface);
void token_cleanup_client(int32_t client_id);
void token_cleanup_source(int32_t source_id);
void token_free(struct dxwl_data_token *entry);
struct dxwl_data_token *token_new(int fd, int32_t client_id, int32_t source_id);
void token_pump(struct dxwl_data_token *entry, size_t *budget);
void toplevel_destroy(struct wl_client *client, struct wl_resource *resource);
void toplevel_icon_add_buffer(struct wl_client *client, struct wl_resource *resource, struct wl_resource *buffer_resource, int32_t scale);
void toplevel_icon_destroy(struct wl_client *client, struct wl_resource *resource);
void toplevel_icon_destroyed(struct wl_resource *resource);
void toplevel_icon_set_name(struct wl_client *client, struct wl_resource *resource, const char *icon_name);
extern const struct xdg_toplevel_interface toplevel_implementation;
void toplevel_move(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat, uint32_t serial);
void toplevel_resize(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat, uint32_t serial, uint32_t edges);
void toplevel_set_app_id(struct wl_client *client, struct wl_resource *resource, const char *app_id);
void toplevel_set_fullscreen(struct wl_client *client, struct wl_resource *resource, struct wl_resource *output);
void toplevel_set_max_size(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height);
void toplevel_set_maximized(struct wl_client *client, struct wl_resource *resource);
void toplevel_set_min_size(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height);
void toplevel_set_minimized(struct wl_client *client, struct wl_resource *resource);
void toplevel_set_parent(struct wl_client *client, struct wl_resource *resource, struct wl_resource *parent);
void toplevel_set_title(struct wl_client *client, struct wl_resource *resource, const char *title);
void toplevel_show_window_menu(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat, uint32_t serial, int32_t x, int32_t y);
void toplevel_unset_fullscreen(struct wl_client *client, struct wl_resource *resource);
void toplevel_unset_maximized(struct wl_client *client, struct wl_resource *resource);
void touch_destroyed(struct wl_resource *resource);
void touch_mark_frame_client(int32_t client_id);
struct dxwl_touch_point *touch_point_of(struct dxwl_seat *seat, int32_t id);
void touch_release(struct wl_client *client, struct wl_resource *resource);
void unlink_buffer(struct dxwl_buffer *buffer);
void unlink_callback(struct dxwl_callback *callback);
void unlink_device(struct dxwl_data_device *device);
void unlink_feedback(struct dxwl_presentation_feedback *feedback);
void unlink_offer(struct dxwl_data_offer *offer);
void unlink_pool(struct dxwl_pool *pool);
void unlink_source(struct dxwl_data_source *source);
void unlink_surface(struct dxwl_surface *surface);
void unlink_token(struct dxwl_data_token *entry);
void viewport_destroy(struct wl_client *client, struct wl_resource *resource);
void viewport_destroyed(struct wl_resource *resource);
void viewport_set_destination(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height);
void viewport_set_source(struct wl_client *client, struct wl_resource *resource, wl_fixed_t x, wl_fixed_t y, wl_fixed_t width, wl_fixed_t height);
void viewporter_destroy(struct wl_client *client, struct wl_resource *resource);
void viewporter_get_viewport(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface_resource);
void vk_destroy(struct wl_client *client, struct wl_resource *resource);
void vk_destroyed(struct wl_resource *resource);
void vk_key(struct wl_client *client, struct wl_resource *resource, uint32_t time, uint32_t key, uint32_t state);
void vk_keymap(struct wl_client *client, struct wl_resource *resource, uint32_t format, int32_t fd, uint32_t size);
void vk_manager_create(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat, uint32_t id);
void vk_modifiers(struct wl_client *client, struct wl_resource *resource, uint32_t depressed, uint32_t latched, uint32_t locked, uint32_t group);
void write_u32_le(uint8_t *dst, int32_t offset, uint32_t value);
void xdg_output_destroy(struct wl_client *client, struct wl_resource *resource);
void xdg_output_destroyed(struct wl_resource *resource);
void xdg_output_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void xdg_output_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *output_resource);
void xdg_surface_ack_configure(struct wl_client *client, struct wl_resource *resource, uint32_t serial);
void xdg_surface_destroy(struct wl_client *client, struct wl_resource *resource);
void xdg_surface_get_popup(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *parent, struct wl_resource *positioner);
void xdg_surface_get_toplevel(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void xdg_surface_set_window_geometry(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width, int32_t height);
void xdg_wm_base_create_positioner(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void xdg_wm_base_destroy(struct wl_client *client, struct wl_resource *resource);
void xdg_wm_base_get_xdg_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *surface_resource);
void xdg_wm_base_pong(struct wl_client *client, struct wl_resource *resource, uint32_t serial);

#endif
