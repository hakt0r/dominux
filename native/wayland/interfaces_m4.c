#include "internal.h"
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
    NULL,
    NULL,
    &wl_region_interface,
};
static const struct wl_message dxwl_locked_pointer_requests[] = {
    {"destroy", "", NULL},
    {"set_cursor_position_hint", "ff", dxwl_locked_pointer_types + 0},
    {"set_region", "?o", dxwl_locked_pointer_types + 2},
};
static const struct wl_message dxwl_locked_pointer_events[] = {
    {"locked", "", NULL},
    {"unlocked", "", NULL},
};
const struct wl_interface dxwl_locked_pointer_v1_interface = {
    "zwp_locked_pointer_v1", 1, 3, dxwl_locked_pointer_requests, 2, dxwl_locked_pointer_events,
};
static const struct wl_interface *dxwl_confined_pointer_types[] = {
    &wl_region_interface,
};
static const struct wl_message dxwl_confined_pointer_requests[] = {
    {"destroy", "", NULL},
    {"set_region", "?o", dxwl_confined_pointer_types + 0},
};
static const struct wl_message dxwl_confined_pointer_events[] = {
    {"confined", "", NULL},
    {"unconfined", "", NULL},
};
const struct wl_interface dxwl_confined_pointer_v1_interface = {
    "zwp_confined_pointer_v1", 1, 2, dxwl_confined_pointer_requests, 2, dxwl_confined_pointer_events,
};
static const struct wl_interface *dxwl_pointer_constraints_types[] = {
    &dxwl_locked_pointer_v1_interface,   &wl_surface_interface, &wl_pointer_interface, &wl_region_interface, NULL,
    &dxwl_confined_pointer_v1_interface, &wl_surface_interface, &wl_pointer_interface, &wl_region_interface, NULL,
};
static const struct wl_message dxwl_pointer_constraints_requests[] = {
    {"destroy", "", NULL},
    {"lock_pointer", "noo?ou", dxwl_pointer_constraints_types + 0},
    {"confine_pointer", "noo?ou", dxwl_pointer_constraints_types + 5},
};
const struct wl_interface dxwl_pointer_constraints_v1_interface = {
    "zwp_pointer_constraints_v1", 1, 3, dxwl_pointer_constraints_requests, 0, NULL,
};
static const struct wl_interface *dxwl_relative_pointer_mgr_types[] = {
    &dxwl_relative_pointer_v1_interface,
    &wl_pointer_interface,
};
static const struct wl_message dxwl_relative_pointer_mgr_requests[] = {
    {"destroy", "", NULL},
    {"get_relative_pointer", "no", dxwl_relative_pointer_mgr_types + 0},
};
const struct wl_interface dxwl_relative_pointer_manager_v1_interface = {
    "zwp_relative_pointer_manager_v1", 1, 2, dxwl_relative_pointer_mgr_requests, 0, NULL,
};
static const struct wl_message dxwl_relative_pointer_requests[] = {
    {"destroy", "", NULL},
};
static const struct wl_interface *dxwl_relative_motion_types[] = {
    NULL, NULL, NULL, NULL, NULL, NULL,
};
static const struct wl_message dxwl_relative_pointer_events[] = {
    {"relative_motion", "uuffff", dxwl_relative_motion_types + 0},
};
const struct wl_interface dxwl_relative_pointer_v1_interface = {
    "zwp_relative_pointer_v1", 1, 1, dxwl_relative_pointer_requests, 1, dxwl_relative_pointer_events,
};
static const struct wl_interface *dxwl_swipe_begin_types[] = {
    NULL,
    NULL,
    &wl_surface_interface,
    NULL,
};
static const struct wl_interface *dxwl_swipe_update_types[] = {
    NULL,
    NULL,
    NULL,
};
static const struct wl_interface *dxwl_swipe_end_types[] = {
    NULL,
    NULL,
    NULL,
};
static const struct wl_message dxwl_swipe_requests[] = {
    {"destroy", "", NULL},
};
static const struct wl_message dxwl_swipe_events[] = {
    {"begin", "uuou", dxwl_swipe_begin_types + 0},
    {"update", "uff", dxwl_swipe_update_types + 0},
    {"end", "uui", dxwl_swipe_end_types + 0},
};
const struct wl_interface dxwl_pointer_gesture_swipe_v1_interface = {
    "zwp_pointer_gesture_swipe_v1", 3, 1, dxwl_swipe_requests, 3, dxwl_swipe_events,
};
static const struct wl_interface *dxwl_pinch_begin_types[] = {
    NULL,
    NULL,
    &wl_surface_interface,
    NULL,
};
static const struct wl_interface *dxwl_pinch_update_types[] = {
    NULL, NULL, NULL, NULL, NULL,
};
static const struct wl_interface *dxwl_pinch_end_types[] = {
    NULL,
    NULL,
    NULL,
};
static const struct wl_message dxwl_pinch_requests[] = {
    {"destroy", "", NULL},
};
static const struct wl_message dxwl_pinch_events[] = {
    {"begin", "uuou", dxwl_pinch_begin_types + 0},
    {"update", "uffff", dxwl_pinch_update_types + 0},
    {"end", "uui", dxwl_pinch_end_types + 0},
};
const struct wl_interface dxwl_pointer_gesture_pinch_v1_interface = {
    "zwp_pointer_gesture_pinch_v1", 3, 1, dxwl_pinch_requests, 3, dxwl_pinch_events,
};
static const struct wl_interface *dxwl_hold_begin_types[] = {
    NULL,
    NULL,
    &wl_surface_interface,
    NULL,
};
static const struct wl_interface *dxwl_hold_end_types[] = {
    NULL,
    NULL,
    NULL,
};
static const struct wl_message dxwl_hold_requests[] = {
    {"destroy", "3", NULL},
};
static const struct wl_message dxwl_hold_events[] = {
    {"begin", "3uuou", dxwl_hold_begin_types + 0},
    {"end", "3uui", dxwl_hold_end_types + 0},
};
const struct wl_interface dxwl_pointer_gesture_hold_v1_interface = {
    "zwp_pointer_gesture_hold_v1", 3, 1, dxwl_hold_requests, 2, dxwl_hold_events,
};
static const struct wl_interface *dxwl_gestures_mgr_types[] = {
    &dxwl_pointer_gesture_swipe_v1_interface, &wl_pointer_interface,
    &dxwl_pointer_gesture_pinch_v1_interface, &wl_pointer_interface,
    &dxwl_pointer_gesture_hold_v1_interface,  &wl_pointer_interface,
};
static const struct wl_message dxwl_gestures_mgr_requests[] = {
    {"get_swipe_gesture", "no", dxwl_gestures_mgr_types + 0},
    {"get_pinch_gesture", "no", dxwl_gestures_mgr_types + 2},
    {"release", "2", NULL},
    {"get_hold_gesture", "3no", dxwl_gestures_mgr_types + 4},
};
const struct wl_interface dxwl_pointer_gestures_v1_interface = {
    "zwp_pointer_gestures_v1", 3, 4, dxwl_gestures_mgr_requests, 0, NULL,
};
static const struct wl_interface *dxwl_syncobj_surface_types[] = {
    &dxwl_linux_drm_syncobj_surface_v1_interface,
    &wl_surface_interface,
};
static const struct wl_interface *dxwl_syncobj_timeline_types[] = {
    &dxwl_linux_drm_syncobj_timeline_v1_interface,
    NULL,
};
static const struct wl_message dxwl_syncobj_manager_requests[] = {
    {"destroy", "", NULL},
    {"get_surface", "no", dxwl_syncobj_surface_types + 0},
    {"import_timeline", "nh", dxwl_syncobj_timeline_types + 0},
};
const struct wl_interface dxwl_linux_drm_syncobj_manager_v1_interface = {
    "wp_linux_drm_syncobj_manager_v1", 1, 3, dxwl_syncobj_manager_requests, 0, NULL,
};
static const struct wl_message dxwl_syncobj_timeline_requests[] = {
    {"destroy", "", NULL},
};
const struct wl_interface dxwl_linux_drm_syncobj_timeline_v1_interface = {
    "wp_linux_drm_syncobj_timeline_v1", 1, 1, dxwl_syncobj_timeline_requests, 0, NULL,
};
static const struct wl_interface *dxwl_syncobj_point_types[] = {
    &dxwl_linux_drm_syncobj_timeline_v1_interface, NULL, NULL,
    &dxwl_linux_drm_syncobj_timeline_v1_interface, NULL, NULL,
};
static const struct wl_message dxwl_syncobj_surface_requests[] = {
    {"destroy", "", NULL},
    {"set_acquire_point", "ouu", dxwl_syncobj_point_types + 0},
    {"set_release_point", "ouu", dxwl_syncobj_point_types + 3},
};
const struct wl_interface dxwl_linux_drm_syncobj_surface_v1_interface = {
    "wp_linux_drm_syncobj_surface_v1", 1, 3, dxwl_syncobj_surface_requests, 0, NULL,
};
static const struct wl_interface *dxwl_touch_down_types[] = {
    NULL, NULL, &wl_surface_interface, NULL, NULL, NULL,
};
static const struct wl_interface *dxwl_touch_up_types[] = {
    NULL,
    NULL,
    NULL,
};
static const struct wl_interface *dxwl_touch_motion_types[] = {
    NULL,
    NULL,
    NULL,
    NULL,
};
static const struct wl_interface *dxwl_touch_shape_types[] = {
    NULL,
    NULL,
    NULL,
};
static const struct wl_interface *dxwl_touch_orientation_types[] = {
    NULL,
    NULL,
};
static const struct wl_message dxwl_touch_requests[] = {
    {"release", "3", NULL},
};
static const struct wl_message dxwl_touch_events[] = {
    {"down", "uuoiff", dxwl_touch_down_types + 0},
    {"up", "uui", dxwl_touch_up_types + 0},
    {"motion", "uiff", dxwl_touch_motion_types + 0},
    {"frame", "", NULL},
    {"cancel", "", NULL},
    {"shape", "6iff", dxwl_touch_shape_types + 0},
    {"orientation", "6if", dxwl_touch_orientation_types + 0},
};
const struct wl_interface dxwl_touch_interface = {
    "wl_touch", 9, 1, dxwl_touch_requests, 7, dxwl_touch_events,
};
