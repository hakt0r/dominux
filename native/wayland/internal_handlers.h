#ifndef DOMINUX_WAYLAND_INTERNAL_HANDLERS_H
#define DOMINUX_WAYLAND_INTERNAL_HANDLERS_H
void activation_activate(struct wl_client *client, struct wl_resource *resource, const char *token,
                         struct wl_resource *surface_resource);
void activation_destroy(struct wl_client *client, struct wl_resource *resource);
void activation_get_token(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void activation_token_commit(struct wl_client *client, struct wl_resource *resource);
void activation_token_destroy(struct wl_client *client, struct wl_resource *resource);
void activation_token_set_app_id(struct wl_client *client, struct wl_resource *resource, const char *app_id);
void activation_token_set_serial(struct wl_client *client, struct wl_resource *resource, uint32_t serial,
                                 struct wl_resource *seat);
void activation_token_set_surface(struct wl_client *client, struct wl_resource *resource,
                                  struct wl_resource *surface_resource);
void buffer_destroy(struct wl_client *client, struct wl_resource *resource);
void compositor_create_region(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void compositor_create_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void constraint_create(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                       struct wl_resource *surface_resource, struct wl_resource *pointer_resource,
                       struct wl_resource *region_resource, uint32_t lifetime, int kind);
void constraint_destroy_request(struct wl_client *client, struct wl_resource *resource);
void constraint_hint_request(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y);
void constraint_set_region_request(struct wl_client *client, struct wl_resource *resource,
                                   struct wl_resource *region_resource);
void decoration_destroy(struct wl_client *client, struct wl_resource *resource);
void decoration_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void decoration_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                            struct wl_resource *toplevel);
void decoration_set_mode(struct wl_client *client, struct wl_resource *resource, uint32_t mode);
void decoration_unset_mode(struct wl_client *client, struct wl_resource *resource);
void device_release(struct wl_client *client, struct wl_resource *resource);
void device_set_selection(struct wl_client *client, struct wl_resource *resource, struct wl_resource *source_resource,
                          uint32_t serial);
void device_start_drag(struct wl_client *client, struct wl_resource *resource, struct wl_resource *source,
                       struct wl_resource *origin, struct wl_resource *icon, uint32_t serial);
struct dxwl_buffer *dmabuf_buffer_new(struct wl_client *client, struct wl_resource *resource,
                                      struct dxwl_params *params, uint32_t id, int32_t width, int32_t height,
                                      uint32_t format);
void dmabuf_create_params(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void dmabuf_destroy(struct wl_client *client, struct wl_resource *resource);
struct dxwl_buffer *dmabuf_failed_buffer(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                         int32_t width, int32_t height, uint32_t format);
void dmabuf_feedback_destroy(struct wl_client *client, struct wl_resource *resource);
void dmabuf_get_default_feedback(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void dmabuf_get_surface_feedback(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                 struct wl_resource *surface_resource);
void fractional_scale_destroy(struct wl_client *client, struct wl_resource *resource);
void fractional_scale_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                          struct wl_resource *surface_resource);
void fractional_scale_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void gesture_create(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *pointer,
                    int kind);
void gesture_destroy(struct wl_client *client, struct wl_resource *resource);
void gestures_get_hold(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                       struct wl_resource *pointer);
void gestures_get_pinch(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                        struct wl_resource *pointer);
void gestures_get_swipe(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                        struct wl_resource *pointer);
void gestures_release(struct wl_client *client, struct wl_resource *resource);
void icon_manager_create_icon(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void icon_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void icon_manager_set_icon(struct wl_client *client, struct wl_resource *resource, struct wl_resource *toplevel,
                           struct wl_resource *icon_resource);
void idle_inhibit_manager_create(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                 struct wl_resource *surface_resource);
void idle_inhibit_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void idle_inhibitor_destroy(struct wl_client *client, struct wl_resource *resource);
void idle_notification_destroy(struct wl_client *client, struct wl_resource *resource);
void idle_notifier_create(struct wl_client *client, struct wl_resource *resource, uint32_t id, uint32_t timeout,
                          int kind);
void idle_notifier_destroy(struct wl_client *client, struct wl_resource *resource);
void idle_notifier_get(struct wl_client *client, struct wl_resource *resource, uint32_t id, uint32_t timeout,
                       struct wl_resource *seat);
void idle_notifier_get_input(struct wl_client *client, struct wl_resource *resource, uint32_t id, uint32_t timeout,
                             struct wl_resource *seat);
void input_method_commit(struct wl_client *client, struct wl_resource *resource, uint32_t serial);
void input_method_commit_string(struct wl_client *client, struct wl_resource *resource, const char *text);
void input_method_delete_surrounding_text(struct wl_client *client, struct wl_resource *resource,
                                          uint32_t before_length, uint32_t after_length);
void input_method_destroy(struct wl_client *client, struct wl_resource *resource);
void input_method_get_popup(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                            struct wl_resource *surface_resource);
void input_method_grab_keyboard(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void input_method_grab_release(struct wl_client *client, struct wl_resource *resource);
void input_method_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void input_method_manager_get(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat,
                              uint32_t id);
void input_method_set_preedit_string(struct wl_client *client, struct wl_resource *resource, const char *text,
                                     int32_t cursor_begin, int32_t cursor_end);
void input_panel_get_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                             struct wl_resource *surface_resource);
void input_panel_set_overlay(struct wl_client *client, struct wl_resource *resource);
void input_panel_set_toplevel(struct wl_client *client, struct wl_resource *resource,
                              struct wl_resource *output_resource, uint32_t position);
void input_popup_destroy(struct wl_client *client, struct wl_resource *resource);
void keyboard_release(struct wl_client *client, struct wl_resource *resource);
void manager_create_data_source(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void manager_get_data_device(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                             struct wl_resource *seat_resource);
void manager_release(struct wl_client *client, struct wl_resource *resource);
void offer_accept(struct wl_client *client, struct wl_resource *resource, uint32_t serial, const char *mime_type);
void offer_destroy_request(struct wl_client *client, struct wl_resource *resource);
void offer_finish(struct wl_client *client, struct wl_resource *resource);
void offer_receive(struct wl_client *client, struct wl_resource *resource, const char *mime_type, int32_t fd);
void offer_set_actions(struct wl_client *client, struct wl_resource *resource, uint32_t dnd_actions,
                       uint32_t preferred_action);
void output_release(struct wl_client *client, struct wl_resource *resource);
void params_add(struct wl_client *client, struct wl_resource *resource, int32_t fd, uint32_t plane_idx, uint32_t offset,
                uint32_t stride, uint32_t modifier_hi, uint32_t modifier_lo);
void params_create(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height,
                   uint32_t format, uint32_t flags);
void params_create_immed(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t width,
                         int32_t height, uint32_t format, uint32_t flags);
void params_destroy(struct wl_client *client, struct wl_resource *resource);
void pointer_constraints_confine(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                 struct wl_resource *surface, struct wl_resource *pointer, struct wl_resource *region,
                                 uint32_t lifetime);
void pointer_constraints_destroy(struct wl_client *client, struct wl_resource *resource);
void pointer_constraints_lock(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                              struct wl_resource *surface, struct wl_resource *pointer, struct wl_resource *region,
                              uint32_t lifetime);
void pointer_release(struct wl_client *client, struct wl_resource *resource);
void pointer_set_cursor(struct wl_client *client, struct wl_resource *resource, uint32_t serial,
                        struct wl_resource *surface_resource, int32_t x, int32_t y);
void pool_create_buffer(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t offset,
                        int32_t width, int32_t height, int32_t stride, uint32_t format);
void pool_destroy(struct wl_client *client, struct wl_resource *resource);
void pool_resize(struct wl_client *client, struct wl_resource *resource, int32_t size);
void popup_destroy(struct wl_client *client, struct wl_resource *resource);
void popup_grab(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat, uint32_t serial);
void popup_reposition(struct wl_client *client, struct wl_resource *resource, struct wl_resource *positioner,
                      uint32_t token);
void positioner_destroy(struct wl_client *client, struct wl_resource *resource);
void positioner_set_anchor(struct wl_client *client, struct wl_resource *resource, uint32_t anchor);
void positioner_set_anchor_rect(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y,
                                int32_t width, int32_t height);
void positioner_set_constraint_adjustment(struct wl_client *client, struct wl_resource *resource,
                                          uint32_t constraint_adjustment);
void positioner_set_gravity(struct wl_client *client, struct wl_resource *resource, uint32_t gravity);
void positioner_set_offset(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y);
void positioner_set_parent_configure(struct wl_client *client, struct wl_resource *resource, uint32_t serial);
void positioner_set_parent_size(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height);
void positioner_set_reactive(struct wl_client *client, struct wl_resource *resource);
void positioner_set_size(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height);
void presentation_destroy(struct wl_client *client, struct wl_resource *resource);
void presentation_feedback(struct wl_client *client, struct wl_resource *resource, struct wl_resource *surface_resource,
                           uint32_t id);
void region_add(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width,
                int32_t height);
void region_destroy(struct wl_client *client, struct wl_resource *resource);
void region_subtract(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width,
                     int32_t height);
void relative_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void relative_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                          struct wl_resource *pointer);
void relative_pointer_destroy(struct wl_client *client, struct wl_resource *resource);
void seat_get_keyboard(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void seat_get_pointer(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void seat_get_touch(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void seat_release(struct wl_client *client, struct wl_resource *resource);
void shm_create_pool(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t fd, int32_t size);
void source_destroy(struct wl_client *client, struct wl_resource *resource);
void source_offer(struct wl_client *client, struct wl_resource *resource, const char *mime);
void source_set_actions(struct wl_client *client, struct wl_resource *resource, uint32_t dnd_actions);
void subcompositor_destroy(struct wl_client *client, struct wl_resource *resource);
void subcompositor_get_subsurface(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                  struct wl_resource *surface_resource, struct wl_resource *parent_resource);
void subsurface_destroy(struct wl_client *client, struct wl_resource *resource);
void subsurface_desync(struct wl_client *client, struct wl_resource *resource);
void subsurface_place(struct wl_client *client, struct wl_resource *resource, struct wl_resource *sibling);
void subsurface_set_position(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y);
void subsurface_sync(struct wl_client *client, struct wl_resource *resource);
void surface_attach(struct wl_client *client, struct wl_resource *resource, struct wl_resource *buffer, int32_t x,
                    int32_t y);
void surface_commit(struct wl_client *client, struct wl_resource *resource);
void surface_damage(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width,
                    int32_t height);
void surface_damage_buffer(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width,
                           int32_t height);
void surface_destroy(struct wl_client *client, struct wl_resource *resource);
void surface_frame(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void surface_offset(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y);
void surface_set_buffer_scale(struct wl_client *client, struct wl_resource *resource, int32_t scale);
void surface_set_buffer_transform(struct wl_client *client, struct wl_resource *resource, int32_t transform);
void surface_set_input_region(struct wl_client *client, struct wl_resource *resource,
                              struct wl_resource *region_resource);
void surface_set_opaque_region(struct wl_client *client, struct wl_resource *resource,
                               struct wl_resource *region_resource);
void syncobj_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void syncobj_manager_get_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                 struct wl_resource *surface_resource);
void syncobj_manager_import(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t fd);
void syncobj_surface_destroy(struct wl_client *client, struct wl_resource *resource);
void syncobj_surface_set_acquire(struct wl_client *client, struct wl_resource *resource,
                                 struct wl_resource *timeline_resource, uint32_t point_hi, uint32_t point_lo);
void syncobj_surface_set_release(struct wl_client *client, struct wl_resource *resource,
                                 struct wl_resource *timeline_resource, uint32_t point_hi, uint32_t point_lo);
void syncobj_timeline_destroy(struct wl_client *client, struct wl_resource *resource);
void text_input_commit(struct wl_client *client, struct wl_resource *resource);
void text_input_destroy(struct wl_client *client, struct wl_resource *resource);
void text_input_disable(struct wl_client *client, struct wl_resource *resource);
void text_input_enable(struct wl_client *client, struct wl_resource *resource);
void text_input_hide_input_panel(struct wl_client *client, struct wl_resource *resource);
void text_input_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void text_input_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                            struct wl_resource *seat);
void text_input_set_available_actions(struct wl_client *client, struct wl_resource *resource,
                                      struct wl_array *available_actions);
void text_input_set_content_type(struct wl_client *client, struct wl_resource *resource, uint32_t hint,
                                 uint32_t purpose);
void text_input_set_cursor_rectangle(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y,
                                     int32_t width, int32_t height);
void text_input_set_surrounding_text(struct wl_client *client, struct wl_resource *resource, const char *text,
                                     int32_t cursor, int32_t anchor);
void text_input_set_text_change_cause(struct wl_client *client, struct wl_resource *resource, uint32_t cause);
void text_input_show_input_panel(struct wl_client *client, struct wl_resource *resource);
void toplevel_destroy(struct wl_client *client, struct wl_resource *resource);
void toplevel_icon_add_buffer(struct wl_client *client, struct wl_resource *resource,
                              struct wl_resource *buffer_resource, int32_t scale);
void toplevel_icon_destroy(struct wl_client *client, struct wl_resource *resource);
void toplevel_icon_set_name(struct wl_client *client, struct wl_resource *resource, const char *icon_name);
void toplevel_move(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat, uint32_t serial);
void toplevel_resize(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat, uint32_t serial,
                     uint32_t edges);
void toplevel_set_app_id(struct wl_client *client, struct wl_resource *resource, const char *app_id);
void toplevel_set_fullscreen(struct wl_client *client, struct wl_resource *resource, struct wl_resource *output);
void toplevel_set_max_size(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height);
void toplevel_set_maximized(struct wl_client *client, struct wl_resource *resource);
void toplevel_set_min_size(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height);
void toplevel_set_minimized(struct wl_client *client, struct wl_resource *resource);
void toplevel_set_parent(struct wl_client *client, struct wl_resource *resource, struct wl_resource *parent);
void toplevel_set_title(struct wl_client *client, struct wl_resource *resource, const char *title);
void toplevel_show_window_menu(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat,
                               uint32_t serial, int32_t x, int32_t y);
void toplevel_unset_fullscreen(struct wl_client *client, struct wl_resource *resource);
void toplevel_unset_maximized(struct wl_client *client, struct wl_resource *resource);
void touch_release(struct wl_client *client, struct wl_resource *resource);
void viewport_destroy(struct wl_client *client, struct wl_resource *resource);
void viewport_set_destination(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height);
void viewport_set_source(struct wl_client *client, struct wl_resource *resource, wl_fixed_t x, wl_fixed_t y,
                         wl_fixed_t width, wl_fixed_t height);
void viewporter_destroy(struct wl_client *client, struct wl_resource *resource);
void viewporter_get_viewport(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                             struct wl_resource *surface_resource);
void vk_destroy(struct wl_client *client, struct wl_resource *resource);
void vk_key(struct wl_client *client, struct wl_resource *resource, uint32_t time, uint32_t key, uint32_t state);
void vk_keymap(struct wl_client *client, struct wl_resource *resource, uint32_t format, int32_t fd, uint32_t size);
void vk_manager_create(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat, uint32_t id);
void vk_modifiers(struct wl_client *client, struct wl_resource *resource, uint32_t depressed, uint32_t latched,
                  uint32_t locked, uint32_t group);
void xdg_output_destroy(struct wl_client *client, struct wl_resource *resource);
void xdg_output_manager_destroy(struct wl_client *client, struct wl_resource *resource);
void xdg_output_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                            struct wl_resource *output_resource);
void xdg_surface_ack_configure(struct wl_client *client, struct wl_resource *resource, uint32_t serial);
void xdg_surface_destroy(struct wl_client *client, struct wl_resource *resource);
void xdg_surface_get_popup(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                           struct wl_resource *parent, struct wl_resource *positioner);
void xdg_surface_get_toplevel(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void xdg_surface_set_window_geometry(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y,
                                     int32_t width, int32_t height);
void xdg_wm_base_create_positioner(struct wl_client *client, struct wl_resource *resource, uint32_t id);
void xdg_wm_base_destroy(struct wl_client *client, struct wl_resource *resource);
void xdg_wm_base_get_xdg_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                 struct wl_resource *surface_resource);
void xdg_wm_base_pong(struct wl_client *client, struct wl_resource *resource, uint32_t serial);
#endif
