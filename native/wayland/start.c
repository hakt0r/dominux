#include "internal.h"
void release_output_list(struct dxwl_output *output)
{
    while (output != NULL) {
        struct dxwl_output *next = output->next;
        struct dxwl_output_resource *entry = output->resources;
        while (entry != NULL) {
            struct dxwl_output_resource *entry_next = entry->next;
            free(entry);
            entry = entry_next;
        }
        free(output);
        output = next;
    }
}
void clear_outputs(void)
{
    struct dxwl_xdg_output *xdg = host.xdg_outputs;
    release_output_list(host.outputs);
    release_output_list(host.retired_outputs);
    host.outputs = NULL;
    host.retired_outputs = NULL;
    while (xdg != NULL) {
        struct dxwl_xdg_output *next = xdg->next;
        free(xdg);
        xdg = next;
    }
    host.xdg_outputs = NULL;
}
void clear_icon_list(struct dxwl_icon_buffer *list)
{
    while (list != NULL) {
        struct dxwl_icon_buffer *next = list->next;
        free(list);
        list = next;
    }
}
void clear_m3_state(void)
{
    while (host.text_inputs != NULL) {
        struct dxwl_text_input *item = host.text_inputs;
        host.text_inputs = item->next;
        free(item);
    }
    while (host.input_methods != NULL) {
        struct dxwl_input_method *item = host.input_methods;
        host.input_methods = item->next;
        free(item);
    }
    while (host.ime_grabs != NULL) {
        struct dxwl_ime_grab *item = host.ime_grabs;
        host.ime_grabs = item->next;
        free(item);
    }
    while (host.input_popups != NULL) {
        struct dxwl_input_popup *item = host.input_popups;
        host.input_popups = item->next;
        free(item);
    }
    while (host.input_panels != NULL) {
        struct dxwl_input_panel *item = host.input_panels;
        host.input_panels = item->next;
        free(item);
    }
    while (host.virtual_keyboards != NULL) {
        struct dxwl_virtual_keyboard *item = host.virtual_keyboards;
        host.virtual_keyboards = item->next;
        free(item);
    }
    while (host.activation_tokens != NULL) {
        struct dxwl_activation_token *item = host.activation_tokens;
        host.activation_tokens = item->next;
        free(item);
    }
    while (host.toplevel_icons != NULL) {
        struct dxwl_toplevel_icon *item = host.toplevel_icons;
        host.toplevel_icons = item->next;
        clear_icon_list(item->buffers);
        free(item);
    }
    while (host.idle_inhibitors != NULL) {
        struct dxwl_idle_inhibitor *item = host.idle_inhibitors;
        host.idle_inhibitors = item->next;
        free(item);
    }
    while (host.idle_notifications != NULL) {
        struct dxwl_idle_notification *item = host.idle_notifications;
        host.idle_notifications = item->next;
        free(item);
    }
}
void clear_m4_state(void)
{
    while (host.constraints != NULL) {
        struct dxwl_constraint *item = host.constraints;
        host.constraints = item->next;
        free(item->region);
        free(item);
    }
    while (host.relative_pointers != NULL) {
        struct dxwl_relative_pointer *item = host.relative_pointers;
        host.relative_pointers = item->next;
        free(item);
    }
    while (host.gestures != NULL) {
        struct dxwl_gesture *item = host.gestures;
        host.gestures = item->next;
        free(item);
    }
    while (host.syncobj_timelines != NULL) {
        struct dxwl_syncobj_timeline *item = host.syncobj_timelines;
        host.syncobj_timelines = item->next;
        if (item->fd >= 0)
            close(item->fd);
        free(item);
    }
    while (host.syncobj_surfaces != NULL) {
        struct dxwl_syncobj_surface *item = host.syncobj_surfaces;
        host.syncobj_surfaces = item->next;
        syncobj_surface_close_pending(item);
        free(item);
    }
    while (host.seat.touches != NULL) {
        struct dxwl_touch *item = host.seat.touches;
        host.seat.touches = item->next;
        free(item);
    }
    while (host.seat.resources != NULL) {
        struct dxwl_seat_resource *item = host.seat.resources;
        host.seat.resources = item->next;
        free(item);
    }
    if (host.syncobj_device_fd > 0)
        close(host.syncobj_device_fd);
    host.syncobj_device_fd = -1;
}
void host_reset(void)
{
    dxwl_event_cb cb = host.sink.cb;
    void *user = host.sink.user;
    if (host.display != NULL)
        wl_display_destroy(host.display);
    clear_m5_state();
    clear_m4_state();
    clear_m3_state();
    clear_outputs();
    clear_data_state();
    flush_pending_fds();
    free_event_queue();
    free(host.seat.keymap);
    memset(&host, 0, sizeof(host));
    host.sink.cb = cb;
    host.sink.user = user;
}
struct dxwl_host host;
void add_globals(void)
{
    struct dxwl_output *output;
    wl_global_create(host.display, &wl_compositor_interface, 6, NULL, bind_compositor);
    wl_global_create(host.display, &wl_shm_interface, 1, NULL, bind_shm);
    wl_global_create(host.display, &wl_seat_interface, 5, NULL, bind_seat);
    wl_global_create(host.display, &xdg_wm_base_interface, 6, NULL, bind_wm_base);
    wl_global_create(host.display, &wl_subcompositor_interface, 1, NULL, bind_subcompositor);
    wl_global_create(host.display, &wp_viewporter_interface, 1, NULL, bind_viewporter);
    wl_global_create(host.display, &wp_fractional_scale_manager_v1_interface, 1, NULL, bind_fractional_scale);
    wl_global_create(host.display, &zxdg_decoration_manager_v1_interface, 2, NULL, bind_decoration);
    wl_global_create(host.display, &zwp_linux_dmabuf_v1_interface, 5, NULL, bind_dmabuf);
    wl_global_create(host.display, &wl_data_device_manager_interface, 3, NULL, bind_data_device_manager);
    wl_global_create(host.display, &wp_presentation_interface, 2, NULL, bind_presentation);
    wl_global_create(host.display, &dxwl_xdg_output_manager_interface, 3, NULL, bind_xdg_output_manager);
    wl_global_create(host.display, &dxwl_text_input_manager_v3_interface, 2, NULL, bind_text_input_manager);
    wl_global_create(host.display, &dxwl_input_method_manager_v2_interface, 1, NULL, bind_input_method_manager);
    wl_global_create(host.display, &dxwl_input_panel_v1_interface, 1, NULL, bind_input_panel);
    wl_global_create(host.display, &dxwl_virtual_keyboard_manager_v1_interface, 1, NULL, bind_virtual_keyboard_manager);
    wl_global_create(host.display, &dxwl_activation_v1_interface, 1, NULL, bind_activation);
    wl_global_create(host.display, &dxwl_toplevel_icon_manager_v1_interface, 1, NULL, bind_toplevel_icon_manager);
    wl_global_create(host.display, &dxwl_idle_inhibit_manager_v1_interface, 1, NULL, bind_idle_inhibit_manager);
    wl_global_create(host.display, &dxwl_ext_idle_notifier_v1_interface, 2, NULL, bind_idle_notifier);
    wl_global_create(host.display, &dxwl_pointer_constraints_v1_interface, 1, NULL, bind_pointer_constraints);
    wl_global_create(host.display, &dxwl_relative_pointer_manager_v1_interface, 1, NULL, bind_relative_pointer_manager);
    wl_global_create(host.display, &dxwl_pointer_gestures_v1_interface, 3, NULL, bind_pointer_gestures);
    wl_global_create(host.display, &dxwl_linux_drm_syncobj_manager_v1_interface, 1, NULL, bind_syncobj_manager);
    wl_global_create(host.display, &dxwl_primary_selection_device_manager_interface, 1, NULL,
                     bind_primary_selection_manager);
    wl_global_create(host.display, &dxwl_gtk_primary_selection_device_manager_interface, 1, NULL,
                     bind_gtk_primary_selection_manager);
    wl_global_create(host.display, &dxwl_cursor_shape_manager_v1_interface, 2, NULL, bind_cursor_shape_manager);
    wl_global_create(host.display, &dxwl_output_capture_source_manager_interface, 1, NULL, bind_capture_source_manager);
    wl_global_create(host.display, &dxwl_foreign_capture_source_manager_interface, 1, NULL,
                     bind_foreign_capture_source_manager);
    wl_global_create(host.display, &dxwl_capture_manager_interface, 1, NULL, bind_capture_manager);
    wl_global_create(host.display, &dxwl_layer_shell_interface, 5, NULL, bind_layer_shell);
    wl_global_create(host.display, &dxwl_screencopy_manager_interface, 3, NULL, bind_screencopy_manager);
    output = new_output_record(0);
    if (output != NULL)
        register_output_global(output);
}
int dxwl_abi(void) { return DXWL_ABI_VERSION; }
const char *dxwl_error(void) { return host.error_text; }
int dxwl_start(const char *name)
{
    const char *runtime;
    if (host.display != NULL)
        return DXWL_OK;
    if (name == NULL || name[0] == '\0')
        return DXWL_ERR;
    signal(SIGPIPE, SIG_IGN);
    host.display = wl_display_create();
    if (host.display == NULL)
        goto failed;
    host.loop = wl_display_get_event_loop(host.display);
    if (host.loop == NULL)
        goto failed;
    runtime = getenv("XDG_RUNTIME_DIR");
    if (runtime == NULL || runtime[0] == '\0')
        goto failed;
    if (snprintf(host.socket_path, sizeof(host.socket_path), "%s/%s", runtime, name) >= (int)sizeof(host.socket_path))
        goto failed;
    if (wl_display_add_socket(host.display, name) != 0)
        goto failed;
    host.next_client = 1;
    host.next_surface = 1;
    host.next_buffer = 1;
    host.next_callback = 1;
    host.next_presentation = 1;
    host.next_source = 1;
    host.next_offer = 1;
    host.next_token = 1;
    host.next_text_input = 1;
    host.next_input_method = 1;
    host.next_ime_grab = 1;
    host.next_input_popup = 1;
    host.next_input_panel = 1;
    host.next_virtual_keyboard = 1;
    host.next_activation_token = 1;
    host.next_toplevel_icon = 1;
    host.next_idle_inhibitor = 1;
    host.next_idle_notification = 1;
    host.next_constraint = 1;
    host.next_relative_pointer = 1;
    host.next_gesture = 1;
    host.next_syncobj_timeline = 1;
    host.next_syncobj_surface = 1;
    host.next_cursor_shape_device = 1;
    host.next_capture_source = 1;
    host.next_capture_session = 1;
    host.next_capture_frame = 1;
    host.next_screencopy_frame = 1;
    host.next_layer_surface = 1;
    host.seat.id = DXWL_SEAT_ID;
    host.seat.caps = DXWL_SEAT_CAPS;
    host.syncobj_device_fd = -1;
    dmabuf_reset_formats();
    host.client_created.notify = client_created;
    wl_display_add_client_created_listener(host.display, &host.client_created);
    add_globals();
    return DXWL_OK;
failed:
    host_reset();
    snprintf(host.error_text, sizeof(host.error_text), "%s", "wayland start failed");
    return DXWL_ERR;
}
int dxwl_subscribe(dxwl_event_cb cb, void *user)
{
    host.sink.cb = cb;
    host.sink.user = user;
    return DXWL_OK;
}
const char *dxwl_socket(void) { return host.socket_path; }
int dxwl_fd(void)
{
    if (host.loop == NULL)
        return -1;
    return wl_event_loop_get_fd(host.loop);
}
void expire_closing_surfaces(void)
{
    struct dxwl_surface *surface;
    struct dxwl_surface *next;
    int64_t now = now_ms();
    for (surface = host.surfaces; surface != NULL; surface = next) {
        next = surface->next;
        if (surface->closing && surface->close_deadline_ms <= now)
            destroy_surface_now(surface);
    }
}
void clear_m5_state(void)
{
    while (host.capture_frames != NULL) {
        struct dxwl_capture_frame *frame = host.capture_frames;
        host.capture_frames = frame->next;
        free(frame);
    }
    while (host.capture_sessions != NULL) {
        struct dxwl_capture_session *session = host.capture_sessions;
        host.capture_sessions = session->next;
        free(session);
    }
    while (host.capture_sources != NULL) {
        struct dxwl_capture_source *source = host.capture_sources;
        host.capture_sources = source->next;
        free(source);
    }
    while (host.screencopy_frames != NULL) {
        struct dxwl_screencopy_frame *frame = host.screencopy_frames;
        host.screencopy_frames = frame->next;
        free(frame);
    }
    while (host.layer_surfaces != NULL) {
        struct dxwl_layer_surface *layer = host.layer_surfaces;
        host.layer_surfaces = layer->next;
        if (layer->surface_ref != NULL)
            layer->surface_ref->layer_surface = NULL;
        free(layer);
    }
}
int dxwl_dispatch(int32_t timeout_ms)
{
    int result;
    if (host.loop == NULL || timeout_ms < 0)
        return DXWL_ERR;
    result = wl_event_loop_dispatch(host.loop, (int)timeout_ms);
    expire_closing_surfaces();
    wl_display_flush_clients(host.display);
    flush_pending_fds();
    return result < 0 ? DXWL_ERR : DXWL_OK;
}
int dxwl_flush(void)
{
    if (host.display == NULL)
        return DXWL_ERR;
    expire_closing_surfaces();
    wl_display_flush_clients(host.display);
    flush_pending_fds();
    return DXWL_OK;
}
int dxwl_event_ack(int32_t count)
{
    if (count <= 0)
        count = host.event_pending;
    queue_event_ack(count);
    return host.event_pending;
}
uint32_t dxwl_events_dropped(void) { return (uint32_t)host.events_dropped; }
void dxwl_stop(void) { host_reset(); }
