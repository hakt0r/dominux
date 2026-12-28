#ifndef DOMINUX_WAYLAND_INTERNAL_TYPES_INPUT_H
#define DOMINUX_WAYLAND_INTERNAL_TYPES_INPUT_H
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
#endif
