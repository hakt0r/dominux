#include "internal.h"

/* wp_presentation v2, spelled out here so the host needs no extra object. */
extern const struct wl_interface dxwl_presentation_feedback_interface;

static const struct wl_interface *dxwl_presentation_types[] = {
    NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    &wl_surface_interface, &dxwl_presentation_feedback_interface, &wl_output_interface,
};

static const struct wl_message dxwl_presentation_requests[] = {
    { "destroy", "", dxwl_presentation_types + 0 },
    { "feedback", "on", dxwl_presentation_types + 7 },
};

static const struct wl_message dxwl_presentation_events[] = {
    { "clock_id", "u", dxwl_presentation_types + 0 },
};

const struct wl_interface wp_presentation_interface = {
    "wp_presentation", 2,
    2, dxwl_presentation_requests,
    1, dxwl_presentation_events,
};

static const struct wl_message dxwl_presentation_feedback_events[] = {
    { "sync_output", "o", dxwl_presentation_types + 9 },
    { "presented", "uuuuuuu", dxwl_presentation_types + 0 },
    { "discarded", "", dxwl_presentation_types + 0 },
};

const struct wl_interface dxwl_presentation_feedback_interface = {
    "wp_presentation_feedback", 2,
    0, NULL,
    3, dxwl_presentation_feedback_events,
};

/* xdg-output-unstable-v1, spelled out so the host needs no extra object. */
static const struct wl_message dxwl_xdg_output_requests[] = {
    { "destroy", "", NULL },
};

static const struct wl_message dxwl_xdg_output_events[] = {
    { "logical_position", "ii", NULL },
    { "logical_size", "ii", NULL },
    { "done", "", NULL },
    { "name", "2s", NULL },
    { "description", "2s", NULL },
};

const struct wl_interface dxwl_xdg_output_interface = {
    "zxdg_output_v1", 3,
    1, dxwl_xdg_output_requests,
    5, dxwl_xdg_output_events,
};

static const struct wl_interface *dxwl_xdg_output_manager_types[] = {
    &dxwl_xdg_output_interface, &wl_output_interface,
};

static const struct wl_message dxwl_xdg_output_manager_requests[] = {
    { "destroy", "", dxwl_xdg_output_manager_types + 0 },
    { "get_xdg_output", "no", dxwl_xdg_output_manager_types + 0 },
};

const struct wl_interface dxwl_xdg_output_manager_interface = {
    "zxdg_output_manager_v1", 3,
    2, dxwl_xdg_output_manager_requests,
    0, NULL,
};

/* The M3 protocol interfaces, spelled out here so the host needs no extra
 * objects. Order, signatures and type tables mirror wayland-scanner output. */
extern const struct wl_interface dxwl_text_input_v3_interface;
extern const struct wl_interface dxwl_input_method_v2_interface;
extern const struct wl_interface dxwl_input_popup_surface_v2_interface;
extern const struct wl_interface dxwl_input_method_keyboard_grab_v2_interface;
extern const struct wl_interface dxwl_input_panel_surface_v1_interface;
extern const struct wl_interface dxwl_virtual_keyboard_v1_interface;
extern const struct wl_interface dxwl_activation_token_v1_interface;
extern const struct wl_interface dxwl_toplevel_icon_v1_interface;
extern const struct wl_interface dxwl_ext_idle_notification_v1_interface;
extern const struct wl_interface dxwl_idle_inhibitor_v1_interface;

static const struct wl_interface *dxwl_ti3_types[] = {
    NULL, NULL, NULL, NULL,
    &wl_surface_interface, &wl_surface_interface,
    &dxwl_text_input_v3_interface, &wl_seat_interface,
};

static const struct wl_message dxwl_ti3_requests[] = {
    { "destroy", "", dxwl_ti3_types + 0 },
    { "enable", "", dxwl_ti3_types + 0 },
    { "disable", "", dxwl_ti3_types + 0 },
    { "set_surrounding_text", "sii", dxwl_ti3_types + 0 },
    { "set_text_change_cause", "u", dxwl_ti3_types + 0 },
    { "set_content_type", "uu", dxwl_ti3_types + 0 },
    { "set_cursor_rectangle", "iiii", dxwl_ti3_types + 0 },
    { "commit", "", dxwl_ti3_types + 0 },
    { "set_available_actions", "2a", dxwl_ti3_types + 0 },
    { "show_input_panel", "2", dxwl_ti3_types + 0 },
    { "hide_input_panel", "2", dxwl_ti3_types + 0 },
};

static const struct wl_message dxwl_ti3_events[] = {
    { "enter", "o", dxwl_ti3_types + 4 },
    { "leave", "o", dxwl_ti3_types + 5 },
    { "preedit_string", "?sii", dxwl_ti3_types + 0 },
    { "commit_string", "?s", dxwl_ti3_types + 0 },
    { "delete_surrounding_text", "uu", dxwl_ti3_types + 0 },
    { "done", "u", dxwl_ti3_types + 0 },
    { "action", "2uu", dxwl_ti3_types + 0 },
    { "language", "2s", dxwl_ti3_types + 0 },
    { "preedit_hint", "2uuu", dxwl_ti3_types + 0 },
};

const struct wl_interface dxwl_text_input_v3_interface = {
    "zwp_text_input_v3", 2,
    11, dxwl_ti3_requests,
    9, dxwl_ti3_events,
};

static const struct wl_interface *dxwl_ti_manager_types[] = {
    &dxwl_text_input_v3_interface, &wl_seat_interface,
};

static const struct wl_message dxwl_ti_manager_requests[] = {
    { "destroy", "", dxwl_ti_manager_types + 0 },
    { "get_text_input", "no", dxwl_ti_manager_types + 0 },
};

const struct wl_interface dxwl_text_input_manager_v3_interface = {
    "zwp_text_input_manager_v3", 2,
    2, dxwl_ti_manager_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_im2_popup_types[] = {
    &dxwl_input_popup_surface_v2_interface, &wl_surface_interface,
};

static const struct wl_interface *dxwl_im2_grab_types[] = {
    &dxwl_input_method_keyboard_grab_v2_interface,
};

static const struct wl_message dxwl_im2_requests[] = {
    { "commit_string", "s", NULL },
    { "set_preedit_string", "sii", NULL },
    { "delete_surrounding_text", "uu", NULL },
    { "commit", "u", NULL },
    { "get_input_popup_surface", "no", dxwl_im2_popup_types },
    { "grab_keyboard", "n", dxwl_im2_grab_types },
    { "destroy", "", NULL },
};

static const struct wl_message dxwl_im2_events[] = {
    { "activate", "", NULL },
    { "deactivate", "", NULL },
    { "surrounding_text", "suu", NULL },
    { "text_change_cause", "u", NULL },
    { "content_type", "uu", NULL },
    { "done", "", NULL },
    { "unavailable", "", NULL },
};

const struct wl_interface dxwl_input_method_v2_interface = {
    "zwp_input_method_v2", 1,
    7, dxwl_im2_requests,
    7, dxwl_im2_events,
};

static const struct wl_message dxwl_im2_popup_requests[] = {
    { "destroy", "", NULL },
};

static const struct wl_message dxwl_im2_popup_events[] = {
    { "text_input_rectangle", "iiii", NULL },
};

const struct wl_interface dxwl_input_popup_surface_v2_interface = {
    "zwp_input_popup_surface_v2", 1,
    1, dxwl_im2_popup_requests,
    1, dxwl_im2_popup_events,
};

static const struct wl_message dxwl_im2_grab_requests[] = {
    { "release", "", NULL },
};

static const struct wl_message dxwl_im2_grab_events[] = {
    { "keymap", "uhu", NULL },
    { "key", "uuuu", NULL },
    { "modifiers", "uuuuu", NULL },
    { "repeat_info", "ii", NULL },
};

const struct wl_interface dxwl_input_method_keyboard_grab_v2_interface = {
    "zwp_input_method_keyboard_grab_v2", 1,
    1, dxwl_im2_grab_requests,
    4, dxwl_im2_grab_events,
};

static const struct wl_interface *dxwl_im2_manager_types[] = {
    &wl_seat_interface, &dxwl_input_method_v2_interface,
};

static const struct wl_message dxwl_im2_manager_requests[] = {
    { "get_input_method", "on", dxwl_im2_manager_types },
    { "destroy", "", NULL },
};

const struct wl_interface dxwl_input_method_manager_v2_interface = {
    "zwp_input_method_manager_v2", 1,
    2, dxwl_im2_manager_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_input_panel_types[] = {
    &dxwl_input_panel_surface_v1_interface, &wl_surface_interface,
};

static const struct wl_message dxwl_input_panel_requests[] = {
    { "get_input_panel_surface", "no", dxwl_input_panel_types },
};

const struct wl_interface dxwl_input_panel_v1_interface = {
    "zwp_input_panel_v1", 1,
    1, dxwl_input_panel_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_input_panel_surface_types[] = {
    &wl_output_interface, NULL,
};

static const struct wl_message dxwl_input_panel_surface_requests[] = {
    { "set_toplevel", "ou", dxwl_input_panel_surface_types },
    { "set_overlay_panel", "", NULL },
};

const struct wl_interface dxwl_input_panel_surface_v1_interface = {
    "zwp_input_panel_surface_v1", 1,
    2, dxwl_input_panel_surface_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_vk_manager_types[] = {
    &wl_seat_interface, &dxwl_virtual_keyboard_v1_interface,
};

static const struct wl_message dxwl_vk_manager_requests[] = {
    { "create_virtual_keyboard", "on", dxwl_vk_manager_types },
};

const struct wl_interface dxwl_virtual_keyboard_manager_v1_interface = {
    "zwp_virtual_keyboard_manager_v1", 1,
    1, dxwl_vk_manager_requests,
    0, NULL,
};

static const struct wl_message dxwl_vk_requests[] = {
    { "keymap", "uhu", NULL },
    { "key", "uuu", NULL },
    { "modifiers", "uuuu", NULL },
    { "destroy", "", NULL },
};

const struct wl_interface dxwl_virtual_keyboard_v1_interface = {
    "zwp_virtual_keyboard_v1", 1,
    4, dxwl_vk_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_activation_types[] = {
    NULL, &wl_surface_interface,
};

static const struct wl_interface *dxwl_activation_token_types[] = {
    &dxwl_activation_token_v1_interface,
};

static const struct wl_message dxwl_activation_requests[] = {
    { "destroy", "", NULL },
    { "get_activation_token", "n", dxwl_activation_token_types },
    { "activate", "so", dxwl_activation_types },
};

const struct wl_interface dxwl_activation_v1_interface = {
    "xdg_activation_v1", 1,
    3, dxwl_activation_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_activation_token_serial_types[] = {
    NULL, &wl_seat_interface,
};

static const struct wl_interface *dxwl_activation_token_surface_types[] = {
    &wl_surface_interface,
};

static const struct wl_message dxwl_activation_token_requests[] = {
    { "set_serial", "uo", dxwl_activation_token_serial_types },
    { "set_app_id", "s", NULL },
    { "set_surface", "o", dxwl_activation_token_surface_types },
    { "commit", "", NULL },
    { "destroy", "", NULL },
};

static const struct wl_message dxwl_activation_token_events[] = {
    { "done", "s", NULL },
};

const struct wl_interface dxwl_activation_token_v1_interface = {
    "xdg_activation_token_v1", 1,
    5, dxwl_activation_token_requests,
    1, dxwl_activation_token_events,
};

static const struct wl_interface *dxwl_icon_manager_icon_types[] = {
    &dxwl_toplevel_icon_v1_interface,
};

static const struct wl_interface *dxwl_icon_manager_set_types[] = {
    &xdg_toplevel_interface, &dxwl_toplevel_icon_v1_interface,
};

static const struct wl_message dxwl_icon_manager_requests[] = {
    { "destroy", "", NULL },
    { "create_icon", "n", dxwl_icon_manager_icon_types },
    { "set_icon", "o?o", dxwl_icon_manager_set_types },
};

static const struct wl_message dxwl_icon_manager_events[] = {
    { "icon_size", "i", NULL },
    { "done", "", NULL },
};

const struct wl_interface dxwl_toplevel_icon_manager_v1_interface = {
    "xdg_toplevel_icon_manager_v1", 1,
    3, dxwl_icon_manager_requests,
    2, dxwl_icon_manager_events,
};

static const struct wl_interface *dxwl_icon_buffer_types[] = {
    &wl_buffer_interface, NULL,
};

static const struct wl_message dxwl_toplevel_icon_requests[] = {
    { "destroy", "", NULL },
    { "set_name", "s", NULL },
    { "add_buffer", "oi", dxwl_icon_buffer_types },
};

const struct wl_interface dxwl_toplevel_icon_v1_interface = {
    "xdg_toplevel_icon_v1", 1,
    3, dxwl_toplevel_icon_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_idle_inhibit_types[] = {
    &dxwl_idle_inhibitor_v1_interface, &wl_surface_interface,
};

static const struct wl_message dxwl_idle_inhibit_requests[] = {
    { "destroy", "", NULL },
    { "create_inhibitor", "no", dxwl_idle_inhibit_types },
};

const struct wl_interface dxwl_idle_inhibit_manager_v1_interface = {
    "zwp_idle_inhibit_manager_v1", 1,
    2, dxwl_idle_inhibit_requests,
    0, NULL,
};

static const struct wl_message dxwl_idle_inhibitor_requests[] = {
    { "destroy", "", NULL },
};

const struct wl_interface dxwl_idle_inhibitor_v1_interface = {
    "zwp_idle_inhibitor_v1", 1,
    1, dxwl_idle_inhibitor_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_idle_notify_types[] = {
    &dxwl_ext_idle_notification_v1_interface, NULL, &wl_seat_interface,
};

static const struct wl_message dxwl_idle_notifier_requests[] = {
    { "destroy", "", NULL },
    { "get_idle_notification", "nuo", dxwl_idle_notify_types },
    { "get_input_idle_notification", "2nuo", dxwl_idle_notify_types },
};

const struct wl_interface dxwl_ext_idle_notifier_v1_interface = {
    "ext_idle_notifier_v1", 2,
    3, dxwl_idle_notifier_requests,
    0, NULL,
};

static const struct wl_message dxwl_ext_idle_notification_requests[] = {
    { "destroy", "", NULL },
};

static const struct wl_message dxwl_ext_idle_notification_events[] = {
    { "idled", "", NULL },
    { "resumed", "", NULL },
};

const struct wl_interface dxwl_ext_idle_notification_v1_interface = {
    "ext_idle_notification_v1", 2,
    1, dxwl_ext_idle_notification_requests,
    2, dxwl_ext_idle_notification_events,
};

/* --- M4 protocol interfaces ----------------------------------------------- */

extern const struct wl_interface dxwl_locked_pointer_v1_interface;
extern const struct wl_interface dxwl_confined_pointer_v1_interface;
extern const struct wl_interface dxwl_relative_pointer_v1_interface;
extern const struct wl_interface dxwl_pointer_gesture_swipe_v1_interface;
extern const struct wl_interface dxwl_pointer_gesture_pinch_v1_interface;
extern const struct wl_interface dxwl_pointer_gesture_hold_v1_interface;
extern const struct wl_interface dxwl_linux_drm_syncobj_timeline_v1_interface;
extern const struct wl_interface dxwl_linux_drm_syncobj_surface_v1_interface;
extern const struct wl_interface dxwl_touch_interface;

static const struct wl_interface *dxwl_locked_pointer_types[] = {
    NULL, NULL, &wl_region_interface,
};

static const struct wl_message dxwl_locked_pointer_requests[] = {
    { "destroy", "", NULL },
    { "set_cursor_position_hint", "ff", dxwl_locked_pointer_types + 0 },
    { "set_region", "?o", dxwl_locked_pointer_types + 2 },
};

static const struct wl_message dxwl_locked_pointer_events[] = {
    { "locked", "", NULL },
    { "unlocked", "", NULL },
};

const struct wl_interface dxwl_locked_pointer_v1_interface = {
    "zwp_locked_pointer_v1", 1,
    3, dxwl_locked_pointer_requests,
    2, dxwl_locked_pointer_events,
};

static const struct wl_interface *dxwl_confined_pointer_types[] = {
    &wl_region_interface,
};

static const struct wl_message dxwl_confined_pointer_requests[] = {
    { "destroy", "", NULL },
    { "set_region", "?o", dxwl_confined_pointer_types + 0 },
};

static const struct wl_message dxwl_confined_pointer_events[] = {
    { "confined", "", NULL },
    { "unconfined", "", NULL },
};

const struct wl_interface dxwl_confined_pointer_v1_interface = {
    "zwp_confined_pointer_v1", 1,
    2, dxwl_confined_pointer_requests,
    2, dxwl_confined_pointer_events,
};

static const struct wl_interface *dxwl_pointer_constraints_types[] = {
    &dxwl_locked_pointer_v1_interface, &wl_surface_interface, &wl_pointer_interface,
    &wl_region_interface, NULL,
    &dxwl_confined_pointer_v1_interface, &wl_surface_interface, &wl_pointer_interface,
    &wl_region_interface, NULL,
};

static const struct wl_message dxwl_pointer_constraints_requests[] = {
    { "destroy", "", NULL },
    { "lock_pointer", "noo?ou", dxwl_pointer_constraints_types + 0 },
    { "confine_pointer", "noo?ou", dxwl_pointer_constraints_types + 5 },
};

const struct wl_interface dxwl_pointer_constraints_v1_interface = {
    "zwp_pointer_constraints_v1", 1,
    3, dxwl_pointer_constraints_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_relative_pointer_mgr_types[] = {
    &dxwl_relative_pointer_v1_interface, &wl_pointer_interface,
};

static const struct wl_message dxwl_relative_pointer_mgr_requests[] = {
    { "destroy", "", NULL },
    { "get_relative_pointer", "no", dxwl_relative_pointer_mgr_types + 0 },
};

const struct wl_interface dxwl_relative_pointer_manager_v1_interface = {
    "zwp_relative_pointer_manager_v1", 1,
    2, dxwl_relative_pointer_mgr_requests,
    0, NULL,
};

static const struct wl_message dxwl_relative_pointer_requests[] = {
    { "destroy", "", NULL },
};

static const struct wl_interface *dxwl_relative_motion_types[] = {
    NULL, NULL, NULL, NULL, NULL, NULL,
};

static const struct wl_message dxwl_relative_pointer_events[] = {
    { "relative_motion", "uuffff", dxwl_relative_motion_types + 0 },
};

const struct wl_interface dxwl_relative_pointer_v1_interface = {
    "zwp_relative_pointer_v1", 1,
    1, dxwl_relative_pointer_requests,
    1, dxwl_relative_pointer_events,
};

static const struct wl_interface *dxwl_swipe_begin_types[] = {
    NULL, NULL, &wl_surface_interface, NULL,
};
static const struct wl_interface *dxwl_swipe_update_types[] = {
    NULL, NULL, NULL,
};
static const struct wl_interface *dxwl_swipe_end_types[] = {
    NULL, NULL, NULL,
};

static const struct wl_message dxwl_swipe_requests[] = {
    { "destroy", "", NULL },
};

static const struct wl_message dxwl_swipe_events[] = {
    { "begin", "uuou", dxwl_swipe_begin_types + 0 },
    { "update", "uff", dxwl_swipe_update_types + 0 },
    { "end", "uui", dxwl_swipe_end_types + 0 },
};

const struct wl_interface dxwl_pointer_gesture_swipe_v1_interface = {
    "zwp_pointer_gesture_swipe_v1", 3,
    1, dxwl_swipe_requests,
    3, dxwl_swipe_events,
};

static const struct wl_interface *dxwl_pinch_begin_types[] = {
    NULL, NULL, &wl_surface_interface, NULL,
};
static const struct wl_interface *dxwl_pinch_update_types[] = {
    NULL, NULL, NULL, NULL, NULL,
};
static const struct wl_interface *dxwl_pinch_end_types[] = {
    NULL, NULL, NULL,
};

static const struct wl_message dxwl_pinch_requests[] = {
    { "destroy", "", NULL },
};

static const struct wl_message dxwl_pinch_events[] = {
    { "begin", "uuou", dxwl_pinch_begin_types + 0 },
    { "update", "uffff", dxwl_pinch_update_types + 0 },
    { "end", "uui", dxwl_pinch_end_types + 0 },
};

const struct wl_interface dxwl_pointer_gesture_pinch_v1_interface = {
    "zwp_pointer_gesture_pinch_v1", 3,
    1, dxwl_pinch_requests,
    3, dxwl_pinch_events,
};

static const struct wl_interface *dxwl_hold_begin_types[] = {
    NULL, NULL, &wl_surface_interface, NULL,
};
static const struct wl_interface *dxwl_hold_end_types[] = {
    NULL, NULL, NULL,
};

static const struct wl_message dxwl_hold_requests[] = {
    { "destroy", "3", NULL },
};

static const struct wl_message dxwl_hold_events[] = {
    { "begin", "3uuou", dxwl_hold_begin_types + 0 },
    { "end", "3uui", dxwl_hold_end_types + 0 },
};

const struct wl_interface dxwl_pointer_gesture_hold_v1_interface = {
    "zwp_pointer_gesture_hold_v1", 3,
    1, dxwl_hold_requests,
    2, dxwl_hold_events,
};

static const struct wl_interface *dxwl_gestures_mgr_types[] = {
    &dxwl_pointer_gesture_swipe_v1_interface, &wl_pointer_interface,
    &dxwl_pointer_gesture_pinch_v1_interface, &wl_pointer_interface,
    &dxwl_pointer_gesture_hold_v1_interface, &wl_pointer_interface,
};

static const struct wl_message dxwl_gestures_mgr_requests[] = {
    { "get_swipe_gesture", "no", dxwl_gestures_mgr_types + 0 },
    { "get_pinch_gesture", "no", dxwl_gestures_mgr_types + 2 },
    { "release", "2", NULL },
    { "get_hold_gesture", "3no", dxwl_gestures_mgr_types + 4 },
};

const struct wl_interface dxwl_pointer_gestures_v1_interface = {
    "zwp_pointer_gestures_v1", 3,
    4, dxwl_gestures_mgr_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_syncobj_surface_types[] = {
    &dxwl_linux_drm_syncobj_surface_v1_interface, &wl_surface_interface,
};
static const struct wl_interface *dxwl_syncobj_timeline_types[] = {
    &dxwl_linux_drm_syncobj_timeline_v1_interface, NULL,
};

static const struct wl_message dxwl_syncobj_manager_requests[] = {
    { "destroy", "", NULL },
    { "get_surface", "no", dxwl_syncobj_surface_types + 0 },
    { "import_timeline", "nh", dxwl_syncobj_timeline_types + 0 },
};

const struct wl_interface dxwl_linux_drm_syncobj_manager_v1_interface = {
    "wp_linux_drm_syncobj_manager_v1", 1,
    3, dxwl_syncobj_manager_requests,
    0, NULL,
};

static const struct wl_message dxwl_syncobj_timeline_requests[] = {
    { "destroy", "", NULL },
};

const struct wl_interface dxwl_linux_drm_syncobj_timeline_v1_interface = {
    "wp_linux_drm_syncobj_timeline_v1", 1,
    1, dxwl_syncobj_timeline_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_syncobj_point_types[] = {
    &dxwl_linux_drm_syncobj_timeline_v1_interface, NULL, NULL,
    &dxwl_linux_drm_syncobj_timeline_v1_interface, NULL, NULL,
};

static const struct wl_message dxwl_syncobj_surface_requests[] = {
    { "destroy", "", NULL },
    { "set_acquire_point", "ouu", dxwl_syncobj_point_types + 0 },
    { "set_release_point", "ouu", dxwl_syncobj_point_types + 3 },
};

const struct wl_interface dxwl_linux_drm_syncobj_surface_v1_interface = {
    "wp_linux_drm_syncobj_surface_v1", 1,
    3, dxwl_syncobj_surface_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_touch_down_types[] = {
    NULL, NULL, &wl_surface_interface, NULL, NULL, NULL,
};
static const struct wl_interface *dxwl_touch_up_types[] = {
    NULL, NULL, NULL,
};
static const struct wl_interface *dxwl_touch_motion_types[] = {
    NULL, NULL, NULL, NULL,
};
static const struct wl_interface *dxwl_touch_shape_types[] = {
    NULL, NULL, NULL,
};
static const struct wl_interface *dxwl_touch_orientation_types[] = {
    NULL, NULL,
};

static const struct wl_message dxwl_touch_requests[] = {
    { "release", "3", NULL },
};

static const struct wl_message dxwl_touch_events[] = {
    { "down", "uuoiff", dxwl_touch_down_types + 0 },
    { "up", "uui", dxwl_touch_up_types + 0 },
    { "motion", "uiff", dxwl_touch_motion_types + 0 },
    { "frame", "", NULL },
    { "cancel", "", NULL },
    { "shape", "6iff", dxwl_touch_shape_types + 0 },
    { "orientation", "6if", dxwl_touch_orientation_types + 0 },
};

const struct wl_interface dxwl_touch_interface = {
    "wl_touch", 9,
    1, dxwl_touch_requests,
    7, dxwl_touch_events,
};

/* --- primary selection, cursor shape, capture, layer and screencopy ------- */

static const struct wl_interface *dxwl_primary_selection_types[] = {
    NULL, NULL,
    &dxwl_primary_selection_source_interface,
    &dxwl_primary_selection_device_interface,
    &wl_seat_interface,
    &dxwl_primary_selection_source_interface,
    NULL,
    &dxwl_primary_selection_offer_interface,
    &dxwl_primary_selection_offer_interface,
};

static const struct wl_message dxwl_primary_selection_manager_requests[] = {
    { "create_source", "n", dxwl_primary_selection_types + 2 },
    { "get_device", "no", dxwl_primary_selection_types + 3 },
    { "destroy", "", dxwl_primary_selection_types + 0 },
};

const struct wl_interface dxwl_primary_selection_device_manager_interface = {
    "zwp_primary_selection_device_manager_v1", 1,
    3, dxwl_primary_selection_manager_requests,
    0, NULL,
};

static const struct wl_message dxwl_primary_selection_device_requests[] = {
    { "set_selection", "?ou", dxwl_primary_selection_types + 5 },
    { "destroy", "", dxwl_primary_selection_types + 0 },
};

static const struct wl_message dxwl_primary_selection_device_events[] = {
    { "data_offer", "n", dxwl_primary_selection_types + 7 },
    { "selection", "?o", dxwl_primary_selection_types + 8 },
};

const struct wl_interface dxwl_primary_selection_device_interface = {
    "zwp_primary_selection_device_v1", 1,
    2, dxwl_primary_selection_device_requests,
    2, dxwl_primary_selection_device_events,
};

static const struct wl_message dxwl_primary_selection_offer_requests[] = {
    { "receive", "sh", dxwl_primary_selection_types + 0 },
    { "destroy", "", dxwl_primary_selection_types + 0 },
};

static const struct wl_message dxwl_primary_selection_offer_events[] = {
    { "offer", "s", dxwl_primary_selection_types + 0 },
};

const struct wl_interface dxwl_primary_selection_offer_interface = {
    "zwp_primary_selection_offer_v1", 1,
    2, dxwl_primary_selection_offer_requests,
    1, dxwl_primary_selection_offer_events,
};

static const struct wl_message dxwl_primary_selection_source_requests[] = {
    { "offer", "s", dxwl_primary_selection_types + 0 },
    { "destroy", "", dxwl_primary_selection_types + 0 },
};

static const struct wl_message dxwl_primary_selection_source_events[] = {
    { "send", "sh", dxwl_primary_selection_types + 0 },
    { "cancelled", "", dxwl_primary_selection_types + 0 },
};

const struct wl_interface dxwl_primary_selection_source_interface = {
    "zwp_primary_selection_source_v1", 1,
    2, dxwl_primary_selection_source_requests,
    2, dxwl_primary_selection_source_events,
};

static const struct wl_interface *dxwl_gtk_primary_types[] = {
    NULL, NULL,
    &dxwl_gtk_primary_selection_source_interface,
    &dxwl_gtk_primary_selection_device_interface,
    &wl_seat_interface,
    &dxwl_gtk_primary_selection_source_interface,
    NULL,
    &dxwl_gtk_primary_selection_offer_interface,
    &dxwl_gtk_primary_selection_offer_interface,
};

static const struct wl_message dxwl_gtk_primary_manager_requests[] = {
    { "create_source", "n", dxwl_gtk_primary_types + 2 },
    { "get_device", "no", dxwl_gtk_primary_types + 3 },
    { "destroy", "", dxwl_gtk_primary_types + 0 },
};

const struct wl_interface dxwl_gtk_primary_selection_device_manager_interface = {
    "gtk_primary_selection_device_manager", 1,
    3, dxwl_gtk_primary_manager_requests,
    0, NULL,
};

static const struct wl_message dxwl_gtk_primary_device_requests[] = {
    { "set_selection", "?ou", dxwl_gtk_primary_types + 5 },
    { "destroy", "", dxwl_gtk_primary_types + 0 },
};

static const struct wl_message dxwl_gtk_primary_device_events[] = {
    { "data_offer", "n", dxwl_gtk_primary_types + 7 },
    { "selection", "?o", dxwl_gtk_primary_types + 8 },
};

const struct wl_interface dxwl_gtk_primary_selection_device_interface = {
    "gtk_primary_selection_device", 1,
    2, dxwl_gtk_primary_device_requests,
    2, dxwl_gtk_primary_device_events,
};

static const struct wl_message dxwl_gtk_primary_offer_requests[] = {
    { "receive", "sh", dxwl_gtk_primary_types + 0 },
    { "destroy", "", dxwl_gtk_primary_types + 0 },
};

static const struct wl_message dxwl_gtk_primary_offer_events[] = {
    { "offer", "s", dxwl_gtk_primary_types + 0 },
};

const struct wl_interface dxwl_gtk_primary_selection_offer_interface = {
    "gtk_primary_selection_offer", 1,
    2, dxwl_gtk_primary_offer_requests,
    1, dxwl_gtk_primary_offer_events,
};

static const struct wl_message dxwl_gtk_primary_source_requests[] = {
    { "offer", "s", dxwl_gtk_primary_types + 0 },
    { "destroy", "", dxwl_gtk_primary_types + 0 },
};

static const struct wl_message dxwl_gtk_primary_source_events[] = {
    { "send", "sh", dxwl_gtk_primary_types + 0 },
    { "cancelled", "", dxwl_gtk_primary_types + 0 },
};

const struct wl_interface dxwl_gtk_primary_selection_source_interface = {
    "gtk_primary_selection_source", 1,
    2, dxwl_gtk_primary_source_requests,
    2, dxwl_gtk_primary_source_events,
};

static const struct wl_interface dxwl_tablet_tool_stub_interface = {
    "zwp_tablet_tool_v2", 1,
    0, NULL,
    0, NULL,
};

static const struct wl_interface *dxwl_cursor_shape_types[] = {
    NULL, NULL,
    &dxwl_cursor_shape_device_v1_interface,
    &wl_pointer_interface,
    &dxwl_cursor_shape_device_v1_interface,
    &dxwl_tablet_tool_stub_interface,
};

static const struct wl_message dxwl_cursor_shape_manager_requests[] = {
    { "destroy", "", dxwl_cursor_shape_types + 0 },
    { "get_pointer", "no", dxwl_cursor_shape_types + 2 },
    { "get_tablet_tool_v2", "no", dxwl_cursor_shape_types + 4 },
};

const struct wl_interface dxwl_cursor_shape_manager_v1_interface = {
    "wp_cursor_shape_manager_v1", 2,
    3, dxwl_cursor_shape_manager_requests,
    0, NULL,
};

static const struct wl_message dxwl_cursor_shape_device_requests[] = {
    { "destroy", "", dxwl_cursor_shape_types + 0 },
    { "set_shape", "uu", dxwl_cursor_shape_types + 0 },
};

const struct wl_interface dxwl_cursor_shape_device_v1_interface = {
    "wp_cursor_shape_device_v1", 2,
    2, dxwl_cursor_shape_device_requests,
    0, NULL,
};

static const struct wl_interface dxwl_foreign_handle_stub_interface = {
    "ext_foreign_toplevel_handle_v1", 1,
    0, NULL,
    0, NULL,
};

static const struct wl_interface *dxwl_capture_source_types[] = {
    &dxwl_capture_source_interface,
    &wl_output_interface,
    &dxwl_capture_source_interface,
    &dxwl_foreign_handle_stub_interface,
};

static const struct wl_message dxwl_capture_source_requests[] = {
    { "destroy", "", dxwl_capture_source_types + 0 },
};

const struct wl_interface dxwl_capture_source_interface = {
    "ext_image_capture_source_v1", 1,
    1, dxwl_capture_source_requests,
    0, NULL,
};

static const struct wl_message dxwl_output_capture_manager_requests[] = {
    { "create_source", "no", dxwl_capture_source_types + 0 },
    { "destroy", "", dxwl_capture_source_types + 0 },
};

const struct wl_interface dxwl_output_capture_source_manager_interface = {
    "ext_output_image_capture_source_manager_v1", 1,
    2, dxwl_output_capture_manager_requests,
    0, NULL,
};

static const struct wl_message dxwl_foreign_capture_manager_requests[] = {
    { "create_source", "no", dxwl_capture_source_types + 2 },
    { "destroy", "", dxwl_capture_source_types + 0 },
};

const struct wl_interface dxwl_foreign_capture_source_manager_interface = {
    "ext_foreign_toplevel_image_capture_source_manager_v1", 1,
    2, dxwl_foreign_capture_manager_requests,
    0, NULL,
};

static const struct wl_interface *dxwl_capture_types[] = {
    NULL, NULL, NULL, NULL,
    &dxwl_capture_session_interface,
    &dxwl_capture_source_interface,
    NULL,
    &dxwl_capture_cursor_session_interface,
    &dxwl_capture_source_interface,
    &wl_pointer_interface,
    &dxwl_capture_frame_interface,
    &wl_buffer_interface,
    &dxwl_capture_session_interface,
};

static const struct wl_message dxwl_capture_manager_requests[] = {
    { "create_session", "nou", dxwl_capture_types + 4 },
    { "create_pointer_cursor_session", "noo", dxwl_capture_types + 7 },
    { "destroy", "", dxwl_capture_types + 0 },
};

const struct wl_interface dxwl_capture_manager_interface = {
    "ext_image_copy_capture_manager_v1", 1,
    3, dxwl_capture_manager_requests,
    0, NULL,
};

static const struct wl_message dxwl_capture_session_requests[] = {
    { "create_frame", "n", dxwl_capture_types + 10 },
    { "destroy", "", dxwl_capture_types + 0 },
};

static const struct wl_message dxwl_capture_session_events[] = {
    { "buffer_size", "uu", dxwl_capture_types + 0 },
    { "shm_format", "u", dxwl_capture_types + 0 },
    { "dmabuf_device", "a", dxwl_capture_types + 0 },
    { "dmabuf_format", "ua", dxwl_capture_types + 0 },
    { "done", "", dxwl_capture_types + 0 },
    { "stopped", "", dxwl_capture_types + 0 },
};

const struct wl_interface dxwl_capture_session_interface = {
    "ext_image_copy_capture_session_v1", 1,
    2, dxwl_capture_session_requests,
    6, dxwl_capture_session_events,
};

static const struct wl_message dxwl_capture_frame_requests[] = {
    { "destroy", "", dxwl_capture_types + 0 },
    { "attach_buffer", "o", dxwl_capture_types + 11 },
    { "damage_buffer", "iiii", dxwl_capture_types + 0 },
    { "capture", "", dxwl_capture_types + 0 },
};

static const struct wl_message dxwl_capture_frame_events[] = {
    { "transform", "u", dxwl_capture_types + 0 },
    { "damage", "iiii", dxwl_capture_types + 0 },
    { "presentation_time", "uuu", dxwl_capture_types + 0 },
    { "ready", "", dxwl_capture_types + 0 },
    { "failed", "u", dxwl_capture_types + 0 },
};

const struct wl_interface dxwl_capture_frame_interface = {
    "ext_image_copy_capture_frame_v1", 1,
    4, dxwl_capture_frame_requests,
    5, dxwl_capture_frame_events,
};

static const struct wl_message dxwl_capture_cursor_session_requests[] = {
    { "destroy", "", dxwl_capture_types + 0 },
    { "get_capture_session", "n", dxwl_capture_types + 12 },
};

static const struct wl_message dxwl_capture_cursor_session_events[] = {
    { "enter", "", dxwl_capture_types + 0 },
    { "leave", "", dxwl_capture_types + 0 },
    { "position", "ii", dxwl_capture_types + 0 },
    { "hotspot", "ii", dxwl_capture_types + 0 },
};

const struct wl_interface dxwl_capture_cursor_session_interface = {
    "ext_image_copy_capture_cursor_session_v1", 1,
    2, dxwl_capture_cursor_session_requests,
    4, dxwl_capture_cursor_session_events,
};

static const struct wl_interface *dxwl_layer_types[] = {
    NULL, NULL, NULL, NULL,
    &dxwl_layer_surface_interface,
    &wl_surface_interface,
    &wl_output_interface,
    NULL,
    NULL,
    &xdg_popup_interface,
};

static const struct wl_message dxwl_layer_shell_requests[] = {
    { "get_layer_surface", "no?ous", dxwl_layer_types + 4 },
    { "destroy", "3", dxwl_layer_types + 0 },
};

const struct wl_interface dxwl_layer_shell_interface = {
    "zwlr_layer_shell_v1", 5,
    2, dxwl_layer_shell_requests,
    0, NULL,
};

static const struct wl_message dxwl_layer_surface_requests[] = {
    { "set_size", "uu", dxwl_layer_types + 0 },
    { "set_anchor", "u", dxwl_layer_types + 0 },
    { "set_exclusive_zone", "i", dxwl_layer_types + 0 },
    { "set_margin", "iiii", dxwl_layer_types + 0 },
    { "set_keyboard_interactivity", "u", dxwl_layer_types + 0 },
    { "get_popup", "o", dxwl_layer_types + 9 },
    { "ack_configure", "u", dxwl_layer_types + 0 },
    { "destroy", "", dxwl_layer_types + 0 },
    { "set_layer", "2u", dxwl_layer_types + 0 },
    { "set_exclusive_edge", "5u", dxwl_layer_types + 0 },
};

static const struct wl_message dxwl_layer_surface_events[] = {
    { "configure", "uuu", dxwl_layer_types + 0 },
    { "closed", "", dxwl_layer_types + 0 },
};

const struct wl_interface dxwl_layer_surface_interface = {
    "zwlr_layer_surface_v1", 5,
    10, dxwl_layer_surface_requests,
    2, dxwl_layer_surface_events,
};

static const struct wl_interface *dxwl_screencopy_types[] = {
    NULL, NULL, NULL, NULL,
    &dxwl_screencopy_frame_interface,
    NULL,
    &wl_output_interface,
    &dxwl_screencopy_frame_interface,
    NULL,
    &wl_output_interface,
    NULL, NULL, NULL, NULL,
    &wl_buffer_interface,
    &wl_buffer_interface,
};

static const struct wl_message dxwl_screencopy_manager_requests[] = {
    { "capture_output", "nio", dxwl_screencopy_types + 4 },
    { "capture_output_region", "nioiiii", dxwl_screencopy_types + 7 },
    { "destroy", "", dxwl_screencopy_types + 0 },
};

const struct wl_interface dxwl_screencopy_manager_interface = {
    "zwlr_screencopy_manager_v1", 3,
    3, dxwl_screencopy_manager_requests,
    0, NULL,
};

static const struct wl_message dxwl_screencopy_frame_requests[] = {
    { "copy", "o", dxwl_screencopy_types + 14 },
    { "destroy", "", dxwl_screencopy_types + 0 },
    { "copy_with_damage", "2o", dxwl_screencopy_types + 15 },
};

static const struct wl_message dxwl_screencopy_frame_events[] = {
    { "buffer", "uuuu", dxwl_screencopy_types + 0 },
    { "flags", "u", dxwl_screencopy_types + 0 },
    { "ready", "uuu", dxwl_screencopy_types + 0 },
    { "failed", "", dxwl_screencopy_types + 0 },
    { "damage", "2uuuu", dxwl_screencopy_types + 0 },
    { "linux_dmabuf", "3uuu", dxwl_screencopy_types + 0 },
    { "buffer_done", "3", dxwl_screencopy_types + 0 },
};

const struct wl_interface dxwl_screencopy_frame_interface = {
    "zwlr_screencopy_frame_v1", 3,
    3, dxwl_screencopy_frame_requests,
    7, dxwl_screencopy_frame_events,
};
