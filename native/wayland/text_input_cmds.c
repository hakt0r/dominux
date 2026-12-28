#include "internal.h"
int dxwl_text_input_preedit(int32_t input, const char *text, int32_t cursor_begin, int32_t cursor_end)
{
    struct dxwl_text_input *ti = find_text_input(input);
    if (ti == NULL || ti->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(ti->resource, 2, text == NULL ? "" : text, cursor_begin, cursor_end);
    return DXWL_OK;
}
int dxwl_text_input_commit_string(int32_t input, const char *text)
{
    struct dxwl_text_input *ti = find_text_input(input);
    if (ti == NULL || ti->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(ti->resource, 3, text == NULL ? "" : text);
    return DXWL_OK;
}
int dxwl_text_input_delete_surrounding(int32_t input, uint32_t before_length, uint32_t after_length)
{
    struct dxwl_text_input *ti = find_text_input(input);
    if (ti == NULL || ti->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(ti->resource, 4, before_length, after_length);
    return DXWL_OK;
}
int dxwl_text_input_done(int32_t input)
{
    struct dxwl_text_input *ti = find_text_input(input);
    if (ti == NULL || ti->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(ti->resource, 5, ti->commit_count);
    return DXWL_OK;
}
int dxwl_input_method_activate(int32_t id)
{
    struct dxwl_input_method *method = find_input_method(id);
    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    input_method_clear_pending(method);
    method->active = 1;
    wl_resource_post_event(method->resource, 0);
    return DXWL_OK;
}
int dxwl_input_method_deactivate(int32_t id)
{
    struct dxwl_input_method *method = find_input_method(id);
    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    method->active = 0;
    input_method_clear_pending(method);
    wl_resource_post_event(method->resource, 1);
    return DXWL_OK;
}
int dxwl_input_method_surrounding_text(int32_t id, const char *text, uint32_t cursor, uint32_t anchor)
{
    struct dxwl_input_method *method = find_input_method(id);
    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    wl_resource_post_event(method->resource, 2, text == NULL ? "" : text, cursor, anchor);
    return DXWL_OK;
}
int dxwl_input_method_text_change_cause(int32_t id, uint32_t cause)
{
    struct dxwl_input_method *method = find_input_method(id);
    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    wl_resource_post_event(method->resource, 3, cause);
    return DXWL_OK;
}
int dxwl_input_method_content_type(int32_t id, uint32_t hint, uint32_t purpose)
{
    struct dxwl_input_method *method = find_input_method(id);
    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    wl_resource_post_event(method->resource, 4, hint, purpose);
    return DXWL_OK;
}
int dxwl_input_method_done(int32_t id)
{
    struct dxwl_input_method *method = find_input_method(id);
    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    wl_resource_post_event(method->resource, 5);
    method->done_count++;
    return DXWL_OK;
}
int dxwl_input_popup_rect(int32_t id, int32_t x, int32_t y, int32_t width, int32_t height)
{
    struct dxwl_input_popup *popup;
    for (popup = host.input_popups; popup != NULL; popup = popup->next) {
        if (popup->id != id)
            continue;
        if (popup->resource == NULL)
            return DXWL_ERR;
        wl_resource_post_event(popup->resource, 0, x, y, width, height);
        return DXWL_OK;
    }
    return DXWL_ERR;
}
