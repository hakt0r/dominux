/*
 * wayland.h — the ABI between the C Wayland host and the dominux server's JS. *
 * The host owns the wl_display. It reports requests by calling a JS-provided
 * function pointer (`lib.callback` in rt:ffi) with one `dxwl_event` per
 * transition. Deliveries are queued by rt:ffi and run when the JS side drains
 * them, so a handler may call back into the runtime freely. Commands travel the * other way as plain functions.
 */
#ifndef DOMINUX_WAYLAND_H
#define DOMINUX_WAYLAND_H
#include <stddef.h>
#include <stdint.h>
#include "dominux_export.h"
#include "wayland_event.h"
/* ABI version reported by dxwl_abi(); bumped on shared-layout changes. */
#define DXWL_ABI_VERSION 2
/* Return codes. A command aimed at an object the client destroyed is -1. */
#define DXWL_OK 0
#define DXWL_ERR (-1)
#define DXWL_NO_LIB (-2)
#define DXWL_EMPTY 0
/* --- lifecycle ------------------------------------------------------------ */
/* The flat ABI version; 2 for this header. */
/* Additive event/command additions keep version 2; shared layouts are frozen. */
DX_EXPORT int dxwl_abi(void);
/* Host-owned text of the most recent protocol/start error, or "". */
DX_EXPORT const char *dxwl_error(void);
/* Create the display, every global, and bind `<runtime>/<name>`. 0 on success,
 * DXWL_NO_LIB is retained for ABI compatibility, DXWL_ERR on any error. */
DX_EXPORT int dxwl_start(const char *name);
/* Install the event sink. One sink per process; a second call replaces it. */
DX_EXPORT int dxwl_subscribe(dxwl_event_cb cb, void *user);
/* The bound socket path (absolute) or "" before dxwl_start. */
DX_EXPORT const char *dxwl_socket(void);
/* The wl_event_loop fd to poll for POLLIN; -1 before start. */
DX_EXPORT int dxwl_fd(void);
/* wl_event_loop_dispatch(timeout_ms) + wl_display_flush_clients. Events raised
 * while this runs are delivered through the sink before it returns. */
DX_EXPORT int dxwl_dispatch(int32_t timeout_ms);
/* Push queued server events to the clients and close fds whose deferred
 * lifetime ends after this flush. Commands sent from the present hook
 * (frame_done, presentation feedback) run after dxwl_dispatch. */
DX_EXPORT int dxwl_flush(void);
/* Events delivered to the sink stay valid in a growable queue until the JS
 * side acknowledges them with dxwl_event_ack(count), or dxwl_stop() frees
 * them. Returns the number of events still queued. */
DX_EXPORT int dxwl_event_ack(int32_t count);
/* Total events dropped because the queue hit its cap since dxwl_start(). */
DX_EXPORT uint32_t dxwl_events_dropped(void);
DX_EXPORT void dxwl_stop(void);
/* --- server -> client ----------------------------------------------------- */
/* xdg_toplevel.configure at the X window size; the client answers with a
 * commit. `maximized`/`fullscreen` are 0/1. */
DX_EXPORT int dxwl_configure(int32_t surface, int32_t width, int32_t height, int32_t maximized, int32_t fullscreen);
/* xdg_toplevel.configure with an xdg_toplevel_state bitmask (bit i = state i)
 * and optional configure_bounds (width/height <= 0 omit it). */
DX_EXPORT int dxwl_configure_states(int32_t surface, int32_t width, int32_t height, int32_t states_mask,
                                    int32_t bounds_width, int32_t bounds_height);
/* Complete a frame callback (the token came with DXWL_EV_FRAME). */
DX_EXPORT int dxwl_frame_done(int32_t surface, int32_t callback, uint32_t ms);
/* Answer a DXWL_EV_PRESENTATION feedback with wp_presentation_feedback.presented.
 * Times are nanoseconds on CLOCK_MONOTONIC; the feedback object is consumed. */
DX_EXPORT int dxwl_presentation_done(int32_t feedback, uint32_t tv_sec_hi, uint32_t tv_sec_lo, uint32_t tv_nsec,
                                     uint32_t refresh, uint32_t seq_hi, uint32_t seq_lo, uint32_t flags);
/* Report a feedback as discarded (unmapped/superseded); consumes the resource. */
DX_EXPORT int dxwl_presentation_discarded(int32_t feedback);
/* Report that the feedback is for the given output via sync_output. */
DX_EXPORT int dxwl_presentation_sync_output(int32_t feedback, int32_t output_id);
/* The server consumed the buffer contents. */
DX_EXPORT int dxwl_release_buffer(int32_t buffer);
/* Copy a rectangle (in buffer pixels) of a wl_shm buffer into `dst`.
 * Returns 0 when copied, 1 when not shm, -1 when the buffer/rect is invalid. */
DX_EXPORT int dxwl_buffer_copy_rect(int32_t buffer, int32_t x, int32_t y, int32_t width, int32_t height, uint8_t *dst,
                                    int32_t dst_stride);
/* The X window is gone: send xdg_toplevel.close and keep the server-side
 * resources alive until the client destroys the surface (or a bounded
 * timeout expires), so late requests are not answered with invalid objects. */
DX_EXPORT int dxwl_close_surface(int32_t surface);
/* Describe the single legacy wl_output. Call once after dxwl_start. */
DX_EXPORT int dxwl_output(int32_t width, int32_t height, int32_t scale, const char *name, const char *make,
                          const char *model);
/* Per-head outputs. `add` creates or updates an output's mode/position and
 * integer scale/transform; `meta` sets strings and physical size; `remove`
 * retires an output from the active set. */
DX_EXPORT int dxwl_output_add(int32_t id, int32_t width, int32_t height, int32_t x, int32_t y, int32_t refresh_mhz,
                              int32_t scale, int32_t transform);
DX_EXPORT int dxwl_output_meta(int32_t id, const char *name, const char *description, const char *make,
                               const char *model, int32_t physical_width, int32_t physical_height);
/* xdg-output logical geometry for an output; sent via zxdg_output_v1. */
DX_EXPORT int dxwl_output_logical(int32_t id, int32_t x, int32_t y, int32_t width, int32_t height);
DX_EXPORT int dxwl_output_remove(int32_t id);
DX_EXPORT int dxwl_output_enter(int32_t surface, int32_t output_id);
DX_EXPORT int dxwl_output_leave(int32_t surface, int32_t output_id);
/* --- input: X -> wayland -------------------------------------------------- */
/* Key, button, motion, axis and modifier commands never broadcast: they are
 * delivered only to the client that owns the current keyboard/pointer focus,
 * and return DXWL_ERR when no focus is live (or the client is gone).
 * wl_pointer v5 events (frame/axis_source/axis_discrete) follow the pointer
 * focus; axis_value120 is sent only to pointers bound at v8 or newer. */
DX_EXPORT int dxwl_keyboard_enter(int32_t seat, int32_t surface);
DX_EXPORT int dxwl_keyboard_leave(int32_t seat, int32_t surface);
DX_EXPORT int dxwl_keyboard_key(int32_t seat, uint32_t time, uint32_t key, uint32_t pressed);
DX_EXPORT int dxwl_keyboard_modifiers(int32_t seat, uint32_t depressed, uint32_t latched, uint32_t locked,
                                      uint32_t group);
DX_EXPORT int dxwl_keyboard_repeat_info(int32_t seat, int32_t rate, int32_t delay);
DX_EXPORT int dxwl_set_keymap(const char *text, size_t len);
DX_EXPORT int dxwl_pointer_enter(int32_t seat, int32_t surface, int32_t x, int32_t y);
DX_EXPORT int dxwl_pointer_leave(int32_t seat, int32_t surface);
DX_EXPORT int dxwl_pointer_motion(int32_t seat, uint32_t time, int32_t x, int32_t y);
DX_EXPORT int dxwl_pointer_button(int32_t seat, uint32_t time, uint32_t button, uint32_t pressed);
DX_EXPORT int dxwl_pointer_axis(int32_t seat, uint32_t time, uint32_t axis, int32_t value);
DX_EXPORT int dxwl_pointer_frame(int32_t seat);
DX_EXPORT int dxwl_pointer_axis_source(int32_t seat, uint32_t source);
DX_EXPORT int dxwl_pointer_axis_value120(int32_t seat, uint32_t axis, int32_t value120);
DX_EXPORT int dxwl_pointer_axis_discrete(int32_t seat, uint32_t axis, int32_t discrete);
/* The popup's own window was destroyed server-side. */
DX_EXPORT int dxwl_popup_done(int32_t surface);
/* 1 = server-side decorations (the WM draws the frame), 2 = client-side. */
DX_EXPORT int dxwl_decoration(int32_t surface, int32_t mode);
/* Preferred fractional scale in 120ths: 120 = 1.0, 144 = 1.2, 180 = 1.5. */
DX_EXPORT int dxwl_surface_scale(int32_t surface, int32_t scale);
/* --- data (clipboard and drag) -------------------------------------------- */
/* Read the offer as `mime` into a pipe; returns the read end, or -1. The
 * caller owns the fd. */
DX_EXPORT int dxwl_data_read(int32_t offer, const char *mime);
/* Announce what this side can supply, so Wayland clients can paste from X. */
DX_EXPORT int dxwl_data_source(int32_t seat, const char *mimes);
/* Answer DXWL_EV_DATA_SEND for `token`; the host copies the bytes and writes
 * them non-blockingly, closing and freeing the token once drained (or on
 * error/client close). */
DX_EXPORT int dxwl_data_supply(int32_t token, const char *data, int32_t len);
/* Pump queued non-blocking data transfers without blocking the main loop;
 * a bounded slice is written per call. Call from the JS dispatch/present
 * tick. */
DX_EXPORT int dxwl_data_pump(void);
/* Drop a source (and its offers). */
DX_EXPORT int dxwl_data_source_destroy(int32_t source);
/* Take the selection from a Wayland offer so X clients can paste it. */
DX_EXPORT int dxwl_selection_offer(int32_t seat, int32_t offer);
/* --- primary selection ---------------------------------------------------- */
DX_EXPORT int dxwl_primary_read(int32_t offer, const char *mime);
DX_EXPORT int dxwl_primary_source(int32_t seat, const char *mimes);
DX_EXPORT int dxwl_primary_supply(int32_t token, const char *data, int32_t len);
DX_EXPORT int dxwl_primary_supply_begin(int32_t token);
DX_EXPORT int dxwl_primary_supply_chunk(int32_t token, const char *data, int32_t len);
DX_EXPORT int dxwl_primary_supply_end(int32_t token);
DX_EXPORT int dxwl_primary_pump(void);
DX_EXPORT int dxwl_primary_source_destroy(int32_t source);
/* Chunked answer to DXWL_EV_DATA_SEND (fallback remains dxwl_data_supply). */
DX_EXPORT int dxwl_data_supply_begin(int32_t token);
DX_EXPORT int dxwl_data_supply_chunk(int32_t token, const char *data, int32_t len);
DX_EXPORT int dxwl_data_supply_end(int32_t token);
/* --- drag and drop -------------------------------------------------------- */
DX_EXPORT int dxwl_drag_read(int32_t drag, const char *mime);
DX_EXPORT int dxwl_dnd_icon(int32_t drag, int32_t icon);
DX_EXPORT int dxwl_dnd_source_action(int32_t drag, int32_t action);
DX_EXPORT int dxwl_dnd_drop_performed(int32_t drag);
DX_EXPORT int dxwl_dnd_finished(int32_t drag, int32_t action);
DX_EXPORT int dxwl_dnd_cancelled(int32_t drag);
DX_EXPORT int dxwl_dnd_target_begin(int32_t drag, int32_t surface, const char *mimes);
DX_EXPORT int dxwl_dnd_target_enter(int32_t drag, int32_t surface, int32_t x, int32_t y);
DX_EXPORT int dxwl_dnd_target_motion(int32_t drag, int32_t x, int32_t y);
DX_EXPORT int dxwl_dnd_target_leave(int32_t drag);
DX_EXPORT int dxwl_dnd_target_drop(int32_t drag);
/* --- capture and optional screencopy -------------------------------------- */
DX_EXPORT int dxwl_capture_session_configure(int32_t session, int32_t width, int32_t height, int32_t transform);
DX_EXPORT int dxwl_capture_write(int32_t frame, int32_t buffer, const uint8_t *data, int32_t width, int32_t height,
                                 int32_t stride);
DX_EXPORT int dxwl_capture_damage(int32_t frame, int32_t x, int32_t y, int32_t width, int32_t height);
DX_EXPORT int dxwl_capture_ready(int32_t frame, int32_t transform);
DX_EXPORT int dxwl_capture_failed(int32_t frame, int32_t reason);
DX_EXPORT int dxwl_screencopy_buffer(int32_t frame, int32_t format, int32_t width, int32_t height, int32_t stride);
DX_EXPORT int dxwl_screencopy_write(int32_t frame, int32_t buffer, const uint8_t *data, int32_t width, int32_t height,
                                    int32_t stride);
DX_EXPORT int dxwl_screencopy_damage(int32_t frame, int32_t x, int32_t y, int32_t width, int32_t height);
DX_EXPORT int dxwl_screencopy_ready(int32_t frame);
DX_EXPORT int dxwl_screencopy_failed(int32_t frame);
/* --- layer shell ---------------------------------------------------------- */
DX_EXPORT int dxwl_layer_configure(int32_t surface, int32_t width, int32_t height);
/* --- buffers -------------------------------------------------------------- */
/* Copy a wl_shm buffer into `dst` (ARGB8888 rows, `dst_stride` bytes each).
 * Returns 0 when copied, 1 when the buffer is not shm (use dxwl_buffer_fd),
 * -1 when the buffer is gone. */
DX_EXPORT int dxwl_buffer_copy(int32_t buffer, uint8_t *dst, int32_t dst_stride);
/* A copy of a dmabuf buffer's first plane; ownership of `fd` stays with the host. */
DX_EXPORT int dxwl_buffer_fd(int32_t buffer, int32_t *width, int32_t *height, int32_t *stride, uint32_t *format,
                             int32_t *fd);
/* --- text input / input method -------------------------------------------- */
/* Deliver compositor-side IME edits to a zwp_text_input_v3 object. `preedit`
 * and `commit_string` send their event; `done` applies the pending batch with
 * the object's current commit serial. */
DX_EXPORT int dxwl_text_input_preedit(int32_t input, const char *text, int32_t cursor_begin, int32_t cursor_end);
DX_EXPORT int dxwl_text_input_commit_string(int32_t input, const char *text);
DX_EXPORT int dxwl_text_input_delete_surrounding(int32_t input, uint32_t before_length, uint32_t after_length);
DX_EXPORT int dxwl_text_input_done(int32_t input);
/* Drive a zwp_input_method_v2 object with the focused text input's state. */
DX_EXPORT int dxwl_input_method_activate(int32_t method);
DX_EXPORT int dxwl_input_method_deactivate(int32_t method);
DX_EXPORT int dxwl_input_method_surrounding_text(int32_t method, const char *text, uint32_t cursor, uint32_t anchor);
DX_EXPORT int dxwl_input_method_text_change_cause(int32_t method, uint32_t cause);
DX_EXPORT int dxwl_input_method_content_type(int32_t method, uint32_t hint, uint32_t purpose);
DX_EXPORT int dxwl_input_method_done(int32_t method);
/* Send a text rectangle to a zwp_input_popup_surface_v2 object. */
DX_EXPORT int dxwl_input_popup_rect(int32_t popup, int32_t x, int32_t y, int32_t width, int32_t height);
/* --- pointer constraints, relative pointer, gestures ----------------------- */
/* Activate (1) or deactivate (0) a zwp_locked_pointer_v1 / zwp_confined_pointer_v1.
 * Deactivating a oneshot constraint makes it defunct; activating it again fails. */
DX_EXPORT int dxwl_pointer_constraint_activate(int32_t constraint, int32_t active);
/* wp_relative_pointer_v1.relative_motion; deltas are wl_fixed_t and time is ms. */
DX_EXPORT int dxwl_relative_motion(int32_t seat, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed,
                                   int32_t dx_unaccel_fixed, int32_t dy_unaccel_fixed);
/* zwp_pointer_gestures_v1 swipe, pinch and hold events (fixed-point deltas). */
DX_EXPORT int dxwl_gesture_swipe_begin(int32_t seat, uint32_t time_ms, int32_t fingers);
DX_EXPORT int dxwl_gesture_swipe_update(int32_t seat, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed);
DX_EXPORT int dxwl_gesture_swipe_end(int32_t seat, uint32_t time_ms, int32_t cancelled);
DX_EXPORT int dxwl_gesture_pinch_begin(int32_t seat, uint32_t time_ms, int32_t fingers);
DX_EXPORT int dxwl_gesture_pinch_update(int32_t seat, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed,
                                        int32_t scale_fixed, int32_t rotation_fixed);
DX_EXPORT int dxwl_gesture_pinch_end(int32_t seat, uint32_t time_ms, int32_t cancelled);
DX_EXPORT int dxwl_gesture_hold_begin(int32_t seat, uint32_t time_ms, int32_t fingers);
DX_EXPORT int dxwl_gesture_hold_end(int32_t seat, uint32_t time_ms, int32_t cancelled);
/* --- touch ----------------------------------------------------------------- */
DX_EXPORT int dxwl_touch_down(int32_t seat, int32_t surface, uint32_t time_ms, int32_t id, int32_t x, int32_t y);
DX_EXPORT int dxwl_touch_motion(int32_t seat, uint32_t time_ms, int32_t id, int32_t x, int32_t y);
DX_EXPORT int dxwl_touch_up(int32_t seat, uint32_t time_ms, int32_t id);
DX_EXPORT int dxwl_touch_frame(int32_t seat);
DX_EXPORT int dxwl_touch_cancel(int32_t seat);
/* Update wl_seat.capabilities and broadcast hotplug to every bound seat
 * resource. Removing touch cancels active touch points. */
DX_EXPORT int dxwl_seat_capabilities(int32_t seat, uint32_t caps);
/* --- dmabuf maturity and explicit sync ------------------------------------- */
/* Number of dmabuf planes on a buffer (1 for packed formats, more for NV12/P010). */
DX_EXPORT int dxwl_buffer_plane_count(int32_t buffer);
/* Write 28 bytes for plane `plane` into `dst`: width, height, stride, format,
 * fd (dup, caller closes), modifier_hi, modifier_lo (all little-endian i32).
 * Returns 0 when written, -1 when the buffer/plane is invalid. */
DX_EXPORT int dxwl_buffer_plane_info(int32_t buffer, int32_t plane, uint8_t *dst, int32_t size);
/* Replace the dmabuf feedback table. `spec` lines are "format modifier" or
 * "format modifier_hi modifier_lo" (decimal or 0x hex); blank lines and #
 * comments are skipped. Negative major/minor keeps the current main device. */
DX_EXPORT int dxwl_dmabuf_config(const char *spec, int32_t device_major, int32_t device_minor);
DX_EXPORT int dxwl_dmabuf_device(int32_t device_major, int32_t device_minor);
DX_EXPORT int dxwl_dmabuf_reset(void);
DX_EXPORT int dxwl_dmabuf_format(uint32_t format, uint32_t modifier_hi, uint32_t modifier_lo);
/* The DRM device fd used to signal explicit-sync release points (dup'd). */
DX_EXPORT int dxwl_syncobj_device(int32_t fd);
/* --- idle ---------------------------------------------------------------- */
DX_EXPORT int dxwl_idle_notification_idled(int32_t notification);
DX_EXPORT int dxwl_idle_notification_resumed(int32_t notification);
#endif
