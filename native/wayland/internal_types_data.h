#ifndef DOMINUX_WAYLAND_INTERNAL_TYPES_DATA_H
#define DOMINUX_WAYLAND_INTERNAL_TYPES_DATA_H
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
struct dxwl_capture_session_impl {
    void (*create_frame)(struct wl_client *client, struct wl_resource *resource, uint32_t id);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};
struct dxwl_capture_frame_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*attach_buffer)(struct wl_client *client, struct wl_resource *resource, struct wl_resource *buffer);
    void (*damage_buffer)(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width,
                          int32_t height);
    void (*capture)(struct wl_client *client, struct wl_resource *resource);
};
#endif
