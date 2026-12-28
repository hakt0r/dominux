#ifndef DOMINUX_WAYLAND_INTERNAL_TYPES_H
#define DOMINUX_WAYLAND_INTERNAL_TYPES_H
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
#endif
