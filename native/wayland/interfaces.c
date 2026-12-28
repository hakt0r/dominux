#include "internal.h"
/* wp_presentation v2, spelled out here so the host needs no extra object. */
extern const struct wl_interface dxwl_presentation_feedback_interface;
static const struct wl_interface *dxwl_presentation_types[] = {
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    &wl_surface_interface,
    &dxwl_presentation_feedback_interface,
    &wl_output_interface,
};
static const struct wl_message dxwl_presentation_requests[] = {
    {"destroy", "", dxwl_presentation_types + 0},
    {"feedback", "on", dxwl_presentation_types + 7},
};
static const struct wl_message dxwl_presentation_events[] = {
    {"clock_id", "u", dxwl_presentation_types + 0},
};
const struct wl_interface wp_presentation_interface = {
    "wp_presentation", 2, 2, dxwl_presentation_requests, 1, dxwl_presentation_events,
};
static const struct wl_message dxwl_presentation_feedback_events[] = {
    {"sync_output", "o", dxwl_presentation_types + 9},
    {"presented", "uuuuuuu", dxwl_presentation_types + 0},
    {"discarded", "", dxwl_presentation_types + 0},
};
const struct wl_interface dxwl_presentation_feedback_interface = {
    "wp_presentation_feedback", 2, 0, NULL, 3, dxwl_presentation_feedback_events,
};
/* xdg-output-unstable-v1, spelled out so the host needs no extra object. */
static const struct wl_message dxwl_xdg_output_requests[] = {
    {"destroy", "", NULL},
};
static const struct wl_message dxwl_xdg_output_events[] = {
    {"logical_position", "ii", NULL}, {"logical_size", "ii", NULL}, {"done", "", NULL}, {"name", "2s", NULL},
    {"description", "2s", NULL},
};
const struct wl_interface dxwl_xdg_output_interface = {
    "zxdg_output_v1", 3, 1, dxwl_xdg_output_requests, 5, dxwl_xdg_output_events,
};
static const struct wl_interface *dxwl_xdg_output_manager_types[] = {
    &dxwl_xdg_output_interface,
    &wl_output_interface,
};
static const struct wl_message dxwl_xdg_output_manager_requests[] = {
    {"destroy", "", dxwl_xdg_output_manager_types + 0},
    {"get_xdg_output", "no", dxwl_xdg_output_manager_types + 0},
};
const struct wl_interface dxwl_xdg_output_manager_interface = {
    "zxdg_output_manager_v1", 3, 2, dxwl_xdg_output_manager_requests, 0, NULL,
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
    NULL,
    NULL,
    NULL,
    NULL,
    &wl_surface_interface,
    &wl_surface_interface,
    &dxwl_text_input_v3_interface,
    &wl_seat_interface,
};
static const struct wl_message dxwl_ti3_requests[] = {
    {"destroy", "", dxwl_ti3_types + 0},
    {"enable", "", dxwl_ti3_types + 0},
    {"disable", "", dxwl_ti3_types + 0},
    {"set_surrounding_text", "sii", dxwl_ti3_types + 0},
    {"set_text_change_cause", "u", dxwl_ti3_types + 0},
    {"set_content_type", "uu", dxwl_ti3_types + 0},
    {"set_cursor_rectangle", "iiii", dxwl_ti3_types + 0},
    {"commit", "", dxwl_ti3_types + 0},
    {"set_available_actions", "2a", dxwl_ti3_types + 0},
    {"show_input_panel", "2", dxwl_ti3_types + 0},
    {"hide_input_panel", "2", dxwl_ti3_types + 0},
};
static const struct wl_message dxwl_ti3_events[] = {
    {"enter", "o", dxwl_ti3_types + 4},
    {"leave", "o", dxwl_ti3_types + 5},
    {"preedit_string", "?sii", dxwl_ti3_types + 0},
    {"commit_string", "?s", dxwl_ti3_types + 0},
    {"delete_surrounding_text", "uu", dxwl_ti3_types + 0},
    {"done", "u", dxwl_ti3_types + 0},
    {"action", "2uu", dxwl_ti3_types + 0},
    {"language", "2s", dxwl_ti3_types + 0},
    {"preedit_hint", "2uuu", dxwl_ti3_types + 0},
};
const struct wl_interface dxwl_text_input_v3_interface = {
    "zwp_text_input_v3", 2, 11, dxwl_ti3_requests, 9, dxwl_ti3_events,
};
static const struct wl_interface *dxwl_ti_manager_types[] = {
    &dxwl_text_input_v3_interface,
    &wl_seat_interface,
};
static const struct wl_message dxwl_ti_manager_requests[] = {
    {"destroy", "", dxwl_ti_manager_types + 0},
    {"get_text_input", "no", dxwl_ti_manager_types + 0},
};
const struct wl_interface dxwl_text_input_manager_v3_interface = {
    "zwp_text_input_manager_v3", 2, 2, dxwl_ti_manager_requests, 0, NULL,
};
static const struct wl_interface *dxwl_im2_popup_types[] = {
    &dxwl_input_popup_surface_v2_interface,
    &wl_surface_interface,
};
static const struct wl_interface *dxwl_im2_grab_types[] = {
    &dxwl_input_method_keyboard_grab_v2_interface,
};
static const struct wl_message dxwl_im2_requests[] = {
    {"commit_string", "s", NULL},
    {"set_preedit_string", "sii", NULL},
    {"delete_surrounding_text", "uu", NULL},
    {"commit", "u", NULL},
    {"get_input_popup_surface", "no", dxwl_im2_popup_types},
    {"grab_keyboard", "n", dxwl_im2_grab_types},
    {"destroy", "", NULL},
};
static const struct wl_message dxwl_im2_events[] = {
    {"activate", "", NULL},           {"deactivate", "", NULL},     {"surrounding_text", "suu", NULL},
    {"text_change_cause", "u", NULL}, {"content_type", "uu", NULL}, {"done", "", NULL},
    {"unavailable", "", NULL},
};
const struct wl_interface dxwl_input_method_v2_interface = {
    "zwp_input_method_v2", 1, 7, dxwl_im2_requests, 7, dxwl_im2_events,
};
static const struct wl_message dxwl_im2_popup_requests[] = {
    {"destroy", "", NULL},
};
static const struct wl_message dxwl_im2_popup_events[] = {
    {"text_input_rectangle", "iiii", NULL},
};
const struct wl_interface dxwl_input_popup_surface_v2_interface = {
    "zwp_input_popup_surface_v2", 1, 1, dxwl_im2_popup_requests, 1, dxwl_im2_popup_events,
};
static const struct wl_message dxwl_im2_grab_requests[] = {
    {"release", "", NULL},
};
static const struct wl_message dxwl_im2_grab_events[] = {
    {"keymap", "uhu", NULL},
    {"key", "uuuu", NULL},
    {"modifiers", "uuuuu", NULL},
    {"repeat_info", "ii", NULL},
};
const struct wl_interface dxwl_input_method_keyboard_grab_v2_interface = {
    "zwp_input_method_keyboard_grab_v2", 1, 1, dxwl_im2_grab_requests, 4, dxwl_im2_grab_events,
};
static const struct wl_interface *dxwl_im2_manager_types[] = {
    &wl_seat_interface,
    &dxwl_input_method_v2_interface,
};
static const struct wl_message dxwl_im2_manager_requests[] = {
    {"get_input_method", "on", dxwl_im2_manager_types},
    {"destroy", "", NULL},
};
const struct wl_interface dxwl_input_method_manager_v2_interface = {
    "zwp_input_method_manager_v2", 1, 2, dxwl_im2_manager_requests, 0, NULL,
};
static const struct wl_interface *dxwl_input_panel_types[] = {
    &dxwl_input_panel_surface_v1_interface,
    &wl_surface_interface,
};
static const struct wl_message dxwl_input_panel_requests[] = {
    {"get_input_panel_surface", "no", dxwl_input_panel_types},
};
const struct wl_interface dxwl_input_panel_v1_interface = {
    "zwp_input_panel_v1", 1, 1, dxwl_input_panel_requests, 0, NULL,
};
static const struct wl_interface *dxwl_input_panel_surface_types[] = {
    &wl_output_interface,
    NULL,
};
static const struct wl_message dxwl_input_panel_surface_requests[] = {
    {"set_toplevel", "ou", dxwl_input_panel_surface_types},
    {"set_overlay_panel", "", NULL},
};
const struct wl_interface dxwl_input_panel_surface_v1_interface = {
    "zwp_input_panel_surface_v1", 1, 2, dxwl_input_panel_surface_requests, 0, NULL,
};
static const struct wl_interface *dxwl_vk_manager_types[] = {
    &wl_seat_interface,
    &dxwl_virtual_keyboard_v1_interface,
};
static const struct wl_message dxwl_vk_manager_requests[] = {
    {"create_virtual_keyboard", "on", dxwl_vk_manager_types},
};
const struct wl_interface dxwl_virtual_keyboard_manager_v1_interface = {
    "zwp_virtual_keyboard_manager_v1", 1, 1, dxwl_vk_manager_requests, 0, NULL,
};
static const struct wl_message dxwl_vk_requests[] = {
    {"keymap", "uhu", NULL},
    {"key", "uuu", NULL},
    {"modifiers", "uuuu", NULL},
    {"destroy", "", NULL},
};
const struct wl_interface dxwl_virtual_keyboard_v1_interface = {
    "zwp_virtual_keyboard_v1", 1, 4, dxwl_vk_requests, 0, NULL,
};
static const struct wl_interface *dxwl_activation_types[] = {
    NULL,
    &wl_surface_interface,
};
static const struct wl_interface *dxwl_activation_token_types[] = {
    &dxwl_activation_token_v1_interface,
};
static const struct wl_message dxwl_activation_requests[] = {
    {"destroy", "", NULL},
    {"get_activation_token", "n", dxwl_activation_token_types},
    {"activate", "so", dxwl_activation_types},
};
const struct wl_interface dxwl_activation_v1_interface = {
    "xdg_activation_v1", 1, 3, dxwl_activation_requests, 0, NULL,
};
static const struct wl_interface *dxwl_activation_token_serial_types[] = {
    NULL,
    &wl_seat_interface,
};
static const struct wl_interface *dxwl_activation_token_surface_types[] = {
    &wl_surface_interface,
};
static const struct wl_message dxwl_activation_token_requests[] = {
    {"set_serial", "uo", dxwl_activation_token_serial_types},
    {"set_app_id", "s", NULL},
    {"set_surface", "o", dxwl_activation_token_surface_types},
    {"commit", "", NULL},
    {"destroy", "", NULL},
};
static const struct wl_message dxwl_activation_token_events[] = {
    {"done", "s", NULL},
};
const struct wl_interface dxwl_activation_token_v1_interface = {
    "xdg_activation_token_v1", 1, 5, dxwl_activation_token_requests, 1, dxwl_activation_token_events,
};
static const struct wl_interface *dxwl_icon_manager_icon_types[] = {
    &dxwl_toplevel_icon_v1_interface,
};
static const struct wl_interface *dxwl_icon_manager_set_types[] = {
    &xdg_toplevel_interface,
    &dxwl_toplevel_icon_v1_interface,
};
static const struct wl_message dxwl_icon_manager_requests[] = {
    {"destroy", "", NULL},
    {"create_icon", "n", dxwl_icon_manager_icon_types},
    {"set_icon", "o?o", dxwl_icon_manager_set_types},
};
static const struct wl_message dxwl_icon_manager_events[] = {
    {"icon_size", "i", NULL},
    {"done", "", NULL},
};
const struct wl_interface dxwl_toplevel_icon_manager_v1_interface = {
    "xdg_toplevel_icon_manager_v1", 1, 3, dxwl_icon_manager_requests, 2, dxwl_icon_manager_events,
};
static const struct wl_interface *dxwl_icon_buffer_types[] = {
    &wl_buffer_interface,
    NULL,
};
static const struct wl_message dxwl_toplevel_icon_requests[] = {
    {"destroy", "", NULL},
    {"set_name", "s", NULL},
    {"add_buffer", "oi", dxwl_icon_buffer_types},
};
const struct wl_interface dxwl_toplevel_icon_v1_interface = {
    "xdg_toplevel_icon_v1", 1, 3, dxwl_toplevel_icon_requests, 0, NULL,
};
static const struct wl_interface *dxwl_idle_inhibit_types[] = {
    &dxwl_idle_inhibitor_v1_interface,
    &wl_surface_interface,
};
static const struct wl_message dxwl_idle_inhibit_requests[] = {
    {"destroy", "", NULL},
    {"create_inhibitor", "no", dxwl_idle_inhibit_types},
};
const struct wl_interface dxwl_idle_inhibit_manager_v1_interface = {
    "zwp_idle_inhibit_manager_v1", 1, 2, dxwl_idle_inhibit_requests, 0, NULL,
};
static const struct wl_message dxwl_idle_inhibitor_requests[] = {
    {"destroy", "", NULL},
};
const struct wl_interface dxwl_idle_inhibitor_v1_interface = {
    "zwp_idle_inhibitor_v1", 1, 1, dxwl_idle_inhibitor_requests, 0, NULL,
};
static const struct wl_interface *dxwl_idle_notify_types[] = {
    &dxwl_ext_idle_notification_v1_interface,
    NULL,
    &wl_seat_interface,
};
static const struct wl_message dxwl_idle_notifier_requests[] = {
    {"destroy", "", NULL},
    {"get_idle_notification", "nuo", dxwl_idle_notify_types},
    {"get_input_idle_notification", "2nuo", dxwl_idle_notify_types},
};
const struct wl_interface dxwl_ext_idle_notifier_v1_interface = {
    "ext_idle_notifier_v1", 2, 3, dxwl_idle_notifier_requests, 0, NULL,
};
static const struct wl_message dxwl_ext_idle_notification_requests[] = {
    {"destroy", "", NULL},
};
static const struct wl_message dxwl_ext_idle_notification_events[] = {
    {"idled", "", NULL},
    {"resumed", "", NULL},
};
const struct wl_interface dxwl_ext_idle_notification_v1_interface = {
    "ext_idle_notification_v1", 2, 1, dxwl_ext_idle_notification_requests, 2, dxwl_ext_idle_notification_events,
};
