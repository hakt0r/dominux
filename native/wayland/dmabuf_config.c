#include "internal.h"
uint32_t dmabuf_planes_for(uint32_t format)
{
    if (format == DXWL_DRM_FORMAT_NV12 || format == DXWL_DRM_FORMAT_P010)
        return 2;
    return 1;
}
int dmabuf_add_format_entry(uint32_t format)
{
    uint32_t index;
    for (index = 0; index < host.dmabuf_format_count; index++)
        if (host.dmabuf_formats[index] == format)
            return DXWL_OK;
    if (host.dmabuf_format_count >= DXWL_DMABUF_FORMATS)
        return DXWL_ERR;
    host.dmabuf_formats[host.dmabuf_format_count] = format;
    host.dmabuf_format_planes[host.dmabuf_format_count] = dmabuf_planes_for(format);
    host.dmabuf_format_count++;
    return DXWL_OK;
}
int dmabuf_add_modifier_entry(uint64_t modifier)
{
    uint32_t index;
    for (index = 0; index < host.dmabuf_modifier_count; index++)
        if (host.dmabuf_modifiers[index] == modifier)
            return DXWL_OK;
    if (host.dmabuf_modifier_count >= DXWL_DMABUF_MODIFIERS)
        return DXWL_ERR;
    host.dmabuf_modifiers[host.dmabuf_modifier_count++] = modifier;
    return DXWL_OK;
}
int dxwl_dmabuf_device(int32_t device_major, int32_t device_minor)
{
    if (device_major < 0 || device_minor < 0)
        return DXWL_OK;
    host.dmabuf_device = (uint64_t)makedev((unsigned int)device_major, (unsigned int)device_minor);
    return DXWL_OK;
}
int dxwl_dmabuf_reset(void)
{
    dmabuf_reset_formats();
    host.dmabuf_device = 0;
    return DXWL_OK;
}
int dxwl_dmabuf_format(uint32_t format, uint32_t modifier_hi, uint32_t modifier_lo)
{
    uint64_t modifier = ((uint64_t)modifier_hi << 32) | modifier_lo;
    int result = dmabuf_add_format_entry(format);
    if (result != DXWL_OK)
        return result;
    return dmabuf_add_modifier_entry(modifier);
}
uint64_t parse_u64_token(const char *text, int *ok)
{
    char *end = NULL;
    unsigned long long value;
    *ok = 0;
    if (text == NULL || text[0] == '\0')
        return 0;
    value = strtoull(text, &end, 0);
    if (end == text || *end != '\0')
        return 0;
    *ok = 1;
    return (uint64_t)value;
}
int dxwl_dmabuf_config(const char *spec, int32_t device_major, int32_t device_minor)
{
    const char *cursor = spec;
    if (device_major >= 0 && device_minor >= 0)
        (void)dxwl_dmabuf_device(device_major, device_minor);
    if (cursor == NULL)
        return DXWL_OK;
    while (*cursor != '\0') {
        const char *line_end = strchr(cursor, '\n');
        char line[DXWL_TEXT];
        size_t length = line_end == NULL ? strlen(cursor) : (size_t)(line_end - cursor);
        char *token;
        char *save = NULL;
        int ok = 0;
        uint64_t format;
        if (length >= sizeof(line))
            length = sizeof(line) - 1;
        memcpy(line, cursor, length);
        line[length] = '\0';
        cursor = line_end == NULL ? cursor + strlen(cursor) : line_end + 1;
        token = strtok_r(line, " \t\r", &save);
        if (token == NULL || token[0] == '#')
            continue;
        format = parse_u64_token(token, &ok);
        if (!ok || format > 0xffffffffULL)
            continue;
        if (dmabuf_add_format_entry((uint32_t)format) != DXWL_OK)
            continue;
        token = strtok_r(NULL, " \t\r", &save);
        if (token == NULL)
            continue;
        {
            char *second = strtok_r(NULL, " \t\r", &save);
            int ok_hi = 0;
            uint64_t modifier;
            if (second != NULL) {
                uint64_t hi = parse_u64_token(token, &ok);
                uint64_t lo = parse_u64_token(second, &ok_hi);
                if (!ok || !ok_hi)
                    continue;
                modifier = ((hi & 0xffffffffULL) << 32) | (lo & 0xffffffffULL);
            }
            else {
                modifier = parse_u64_token(token, &ok);
                if (!ok)
                    continue;
            }
            (void)dmabuf_add_modifier_entry(modifier);
        }
    }
    return DXWL_OK;
}
