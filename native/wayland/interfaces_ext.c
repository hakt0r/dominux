#include "internal.h"
static const struct wl_interface *dxwl_primary_selection_types[] = {
    NULL,
    NULL,
    &dxwl_primary_selection_source_interface,
    &dxwl_primary_selection_device_interface,
    &wl_seat_interface,
    &dxwl_primary_selection_source_interface,
    NULL,
    &dxwl_primary_selection_offer_interface,
    &dxwl_primary_selection_offer_interface,
};
static const struct wl_message dxwl_primary_selection_manager_requests[] = {
    {"create_source", "n", dxwl_primary_selection_types + 2},
    {"get_device", "no", dxwl_primary_selection_types + 3},
    {"destroy", "", dxwl_primary_selection_types + 0},
};
const struct wl_interface dxwl_primary_selection_device_manager_interface = {
    "zwp_primary_selection_device_manager_v1", 1, 3, dxwl_primary_selection_manager_requests, 0, NULL,
};
static const struct wl_message dxwl_primary_selection_device_requests[] = {
    {"set_selection", "?ou", dxwl_primary_selection_types + 5},
    {"destroy", "", dxwl_primary_selection_types + 0},
};
static const struct wl_message dxwl_primary_selection_device_events[] = {
    {"data_offer", "n", dxwl_primary_selection_types + 7},
    {"selection", "?o", dxwl_primary_selection_types + 8},
};
const struct wl_interface dxwl_primary_selection_device_interface = {
    "zwp_primary_selection_device_v1",      1, 2,
    dxwl_primary_selection_device_requests, 2, dxwl_primary_selection_device_events,
};
static const struct wl_message dxwl_primary_selection_offer_requests[] = {
    {"receive", "sh", dxwl_primary_selection_types + 0},
    {"destroy", "", dxwl_primary_selection_types + 0},
};
static const struct wl_message dxwl_primary_selection_offer_events[] = {
    {"offer", "s", dxwl_primary_selection_types + 0},
};
const struct wl_interface dxwl_primary_selection_offer_interface = {
    "zwp_primary_selection_offer_v1",      1, 2,
    dxwl_primary_selection_offer_requests, 1, dxwl_primary_selection_offer_events,
};
static const struct wl_message dxwl_primary_selection_source_requests[] = {
    {"offer", "s", dxwl_primary_selection_types + 0},
    {"destroy", "", dxwl_primary_selection_types + 0},
};
static const struct wl_message dxwl_primary_selection_source_events[] = {
    {"send", "sh", dxwl_primary_selection_types + 0},
    {"cancelled", "", dxwl_primary_selection_types + 0},
};
const struct wl_interface dxwl_primary_selection_source_interface = {
    "zwp_primary_selection_source_v1",      1, 2,
    dxwl_primary_selection_source_requests, 2, dxwl_primary_selection_source_events,
};
static const struct wl_interface *dxwl_gtk_primary_types[] = {
    NULL,
    NULL,
    &dxwl_gtk_primary_selection_source_interface,
    &dxwl_gtk_primary_selection_device_interface,
    &wl_seat_interface,
    &dxwl_gtk_primary_selection_source_interface,
    NULL,
    &dxwl_gtk_primary_selection_offer_interface,
    &dxwl_gtk_primary_selection_offer_interface,
};
static const struct wl_message dxwl_gtk_primary_manager_requests[] = {
    {"create_source", "n", dxwl_gtk_primary_types + 2},
    {"get_device", "no", dxwl_gtk_primary_types + 3},
    {"destroy", "", dxwl_gtk_primary_types + 0},
};
const struct wl_interface dxwl_gtk_primary_selection_device_manager_interface = {
    "gtk_primary_selection_device_manager", 1, 3, dxwl_gtk_primary_manager_requests, 0, NULL,
};
static const struct wl_message dxwl_gtk_primary_device_requests[] = {
    {"set_selection", "?ou", dxwl_gtk_primary_types + 5},
    {"destroy", "", dxwl_gtk_primary_types + 0},
};
static const struct wl_message dxwl_gtk_primary_device_events[] = {
    {"data_offer", "n", dxwl_gtk_primary_types + 7},
    {"selection", "?o", dxwl_gtk_primary_types + 8},
};
const struct wl_interface dxwl_gtk_primary_selection_device_interface = {
    "gtk_primary_selection_device", 1, 2, dxwl_gtk_primary_device_requests, 2, dxwl_gtk_primary_device_events,
};
static const struct wl_message dxwl_gtk_primary_offer_requests[] = {
    {"receive", "sh", dxwl_gtk_primary_types + 0},
    {"destroy", "", dxwl_gtk_primary_types + 0},
};
static const struct wl_message dxwl_gtk_primary_offer_events[] = {
    {"offer", "s", dxwl_gtk_primary_types + 0},
};
const struct wl_interface dxwl_gtk_primary_selection_offer_interface = {
    "gtk_primary_selection_offer", 1, 2, dxwl_gtk_primary_offer_requests, 1, dxwl_gtk_primary_offer_events,
};
static const struct wl_message dxwl_gtk_primary_source_requests[] = {
    {"offer", "s", dxwl_gtk_primary_types + 0},
    {"destroy", "", dxwl_gtk_primary_types + 0},
};
static const struct wl_message dxwl_gtk_primary_source_events[] = {
    {"send", "sh", dxwl_gtk_primary_types + 0},
    {"cancelled", "", dxwl_gtk_primary_types + 0},
};
const struct wl_interface dxwl_gtk_primary_selection_source_interface = {
    "gtk_primary_selection_source", 1, 2, dxwl_gtk_primary_source_requests, 2, dxwl_gtk_primary_source_events,
};
static const struct wl_interface dxwl_tablet_tool_stub_interface = {
    "zwp_tablet_tool_v2", 1, 0, NULL, 0, NULL,
};
static const struct wl_interface *dxwl_cursor_shape_types[] = {
    NULL,
    NULL,
    &dxwl_cursor_shape_device_v1_interface,
    &wl_pointer_interface,
    &dxwl_cursor_shape_device_v1_interface,
    &dxwl_tablet_tool_stub_interface,
};
static const struct wl_message dxwl_cursor_shape_manager_requests[] = {
    {"destroy", "", dxwl_cursor_shape_types + 0},
    {"get_pointer", "no", dxwl_cursor_shape_types + 2},
    {"get_tablet_tool_v2", "no", dxwl_cursor_shape_types + 4},
};
const struct wl_interface dxwl_cursor_shape_manager_v1_interface = {
    "wp_cursor_shape_manager_v1", 2, 3, dxwl_cursor_shape_manager_requests, 0, NULL,
};
static const struct wl_message dxwl_cursor_shape_device_requests[] = {
    {"destroy", "", dxwl_cursor_shape_types + 0},
    {"set_shape", "uu", dxwl_cursor_shape_types + 0},
};
const struct wl_interface dxwl_cursor_shape_device_v1_interface = {
    "wp_cursor_shape_device_v1", 2, 2, dxwl_cursor_shape_device_requests, 0, NULL,
};
static const struct wl_interface dxwl_foreign_handle_stub_interface = {
    "ext_foreign_toplevel_handle_v1", 1, 0, NULL, 0, NULL,
};
static const struct wl_interface *dxwl_capture_source_types[] = {
    &dxwl_capture_source_interface,
    &wl_output_interface,
    &dxwl_capture_source_interface,
    &dxwl_foreign_handle_stub_interface,
};
static const struct wl_message dxwl_capture_source_requests[] = {
    {"destroy", "", dxwl_capture_source_types + 0},
};
const struct wl_interface dxwl_capture_source_interface = {
    "ext_image_capture_source_v1", 1, 1, dxwl_capture_source_requests, 0, NULL,
};
static const struct wl_message dxwl_output_capture_manager_requests[] = {
    {"create_source", "no", dxwl_capture_source_types + 0},
    {"destroy", "", dxwl_capture_source_types + 0},
};
const struct wl_interface dxwl_output_capture_source_manager_interface = {
    "ext_output_image_capture_source_manager_v1", 1, 2, dxwl_output_capture_manager_requests, 0, NULL,
};
static const struct wl_message dxwl_foreign_capture_manager_requests[] = {
    {"create_source", "no", dxwl_capture_source_types + 2},
    {"destroy", "", dxwl_capture_source_types + 0},
};
const struct wl_interface dxwl_foreign_capture_source_manager_interface = {
    "ext_foreign_toplevel_image_capture_source_manager_v1", 1, 2, dxwl_foreign_capture_manager_requests, 0, NULL,
};
static const struct wl_interface *dxwl_capture_types[] = {
    NULL,
    NULL,
    NULL,
    NULL,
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
    {"create_session", "nou", dxwl_capture_types + 4},
    {"create_pointer_cursor_session", "noo", dxwl_capture_types + 7},
    {"destroy", "", dxwl_capture_types + 0},
};
const struct wl_interface dxwl_capture_manager_interface = {
    "ext_image_copy_capture_manager_v1", 1, 3, dxwl_capture_manager_requests, 0, NULL,
};
static const struct wl_message dxwl_capture_session_requests[] = {
    {"create_frame", "n", dxwl_capture_types + 10},
    {"destroy", "", dxwl_capture_types + 0},
};
static const struct wl_message dxwl_capture_session_events[] = {
    {"buffer_size", "uu", dxwl_capture_types + 0},  {"shm_format", "u", dxwl_capture_types + 0},
    {"dmabuf_device", "a", dxwl_capture_types + 0}, {"dmabuf_format", "ua", dxwl_capture_types + 0},
    {"done", "", dxwl_capture_types + 0},           {"stopped", "", dxwl_capture_types + 0},
};
const struct wl_interface dxwl_capture_session_interface = {
    "ext_image_copy_capture_session_v1", 1, 2, dxwl_capture_session_requests, 6, dxwl_capture_session_events,
};
static const struct wl_message dxwl_capture_frame_requests[] = {
    {"destroy", "", dxwl_capture_types + 0},
    {"attach_buffer", "o", dxwl_capture_types + 11},
    {"damage_buffer", "iiii", dxwl_capture_types + 0},
    {"capture", "", dxwl_capture_types + 0},
};
static const struct wl_message dxwl_capture_frame_events[] = {
    {"transform", "u", dxwl_capture_types + 0},
    {"damage", "iiii", dxwl_capture_types + 0},
    {"presentation_time", "uuu", dxwl_capture_types + 0},
    {"ready", "", dxwl_capture_types + 0},
    {"failed", "u", dxwl_capture_types + 0},
};
const struct wl_interface dxwl_capture_frame_interface = {
    "ext_image_copy_capture_frame_v1", 1, 4, dxwl_capture_frame_requests, 5, dxwl_capture_frame_events,
};
static const struct wl_message dxwl_capture_cursor_session_requests[] = {
    {"destroy", "", dxwl_capture_types + 0},
    {"get_capture_session", "n", dxwl_capture_types + 12},
};
static const struct wl_message dxwl_capture_cursor_session_events[] = {
    {"enter", "", dxwl_capture_types + 0},
    {"leave", "", dxwl_capture_types + 0},
    {"position", "ii", dxwl_capture_types + 0},
    {"hotspot", "ii", dxwl_capture_types + 0},
};
const struct wl_interface dxwl_capture_cursor_session_interface = {
    "ext_image_copy_capture_cursor_session_v1", 1, 2,
    dxwl_capture_cursor_session_requests,       4, dxwl_capture_cursor_session_events,
};
static const struct wl_interface *dxwl_layer_types[] = {
    NULL,
    NULL,
    NULL,
    NULL,
    &dxwl_layer_surface_interface,
    &wl_surface_interface,
    &wl_output_interface,
    NULL,
    NULL,
    &xdg_popup_interface,
};
static const struct wl_message dxwl_layer_shell_requests[] = {
    {"get_layer_surface", "no?ous", dxwl_layer_types + 4},
    {"destroy", "3", dxwl_layer_types + 0},
};
const struct wl_interface dxwl_layer_shell_interface = {
    "zwlr_layer_shell_v1", 5, 2, dxwl_layer_shell_requests, 0, NULL,
};
static const struct wl_message dxwl_layer_surface_requests[] = {
    {"set_size", "uu", dxwl_layer_types + 0},
    {"set_anchor", "u", dxwl_layer_types + 0},
    {"set_exclusive_zone", "i", dxwl_layer_types + 0},
    {"set_margin", "iiii", dxwl_layer_types + 0},
    {"set_keyboard_interactivity", "u", dxwl_layer_types + 0},
    {"get_popup", "o", dxwl_layer_types + 9},
    {"ack_configure", "u", dxwl_layer_types + 0},
    {"destroy", "", dxwl_layer_types + 0},
    {"set_layer", "2u", dxwl_layer_types + 0},
    {"set_exclusive_edge", "5u", dxwl_layer_types + 0},
};
static const struct wl_message dxwl_layer_surface_events[] = {
    {"configure", "uuu", dxwl_layer_types + 0},
    {"closed", "", dxwl_layer_types + 0},
};
const struct wl_interface dxwl_layer_surface_interface = {
    "zwlr_layer_surface_v1", 5, 10, dxwl_layer_surface_requests, 2, dxwl_layer_surface_events,
};
static const struct wl_interface *dxwl_screencopy_types[] = {
    NULL,
    NULL,
    NULL,
    NULL,
    &dxwl_screencopy_frame_interface,
    NULL,
    &wl_output_interface,
    &dxwl_screencopy_frame_interface,
    NULL,
    &wl_output_interface,
    NULL,
    NULL,
    NULL,
    NULL,
    &wl_buffer_interface,
    &wl_buffer_interface,
};
static const struct wl_message dxwl_screencopy_manager_requests[] = {
    {"capture_output", "nio", dxwl_screencopy_types + 4},
    {"capture_output_region", "nioiiii", dxwl_screencopy_types + 7},
    {"destroy", "", dxwl_screencopy_types + 0},
};
const struct wl_interface dxwl_screencopy_manager_interface = {
    "zwlr_screencopy_manager_v1", 3, 3, dxwl_screencopy_manager_requests, 0, NULL,
};
static const struct wl_message dxwl_screencopy_frame_requests[] = {
    {"copy", "o", dxwl_screencopy_types + 14},
    {"destroy", "", dxwl_screencopy_types + 0},
    {"copy_with_damage", "2o", dxwl_screencopy_types + 15},
};
static const struct wl_message dxwl_screencopy_frame_events[] = {
    {"buffer", "uuuu", dxwl_screencopy_types + 0},   {"flags", "u", dxwl_screencopy_types + 0},
    {"ready", "uuu", dxwl_screencopy_types + 0},     {"failed", "", dxwl_screencopy_types + 0},
    {"damage", "2uuuu", dxwl_screencopy_types + 0},  {"linux_dmabuf", "3uuu", dxwl_screencopy_types + 0},
    {"buffer_done", "3", dxwl_screencopy_types + 0},
};
const struct wl_interface dxwl_screencopy_frame_interface = {
    "zwlr_screencopy_frame_v1", 3, 3, dxwl_screencopy_frame_requests, 7, dxwl_screencopy_frame_events,
};
