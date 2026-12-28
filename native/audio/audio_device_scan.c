#define _POSIX_C_SOURCE 200809L
#include "audio_internal.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>

static void trim_label(char *text)
{
    size_t length = strlen(text);

    while (length > 0 && (text[length - 1] == ' ' || text[length - 1] == '\t' || text[length - 1] == '\n' ||
                          text[length - 1] == '\r')) {
        text[--length] = '\0';
    }
    size_t start = 0;
    while (text[start] == ' ' || text[start] == '\t')
        start++;
    if (start > 0) memmove(text, text + start, strlen(text + start) + 1);
}

static const char *root_of(const dxa_state *s, int proc)
{
    const char *configured = proc ? (s ? s->config.proc_root : "") : (s ? s->config.sysfs_root : "");
    if (configured[0] != '\0') return configured;
    const char *root = getenv(proc ? "DXA_PROC_ROOT" : "DXA_SYSFS_ROOT");
    if (root != NULL && root[0] != '\0') return root;
    return proc ? "/proc" : "/sys";
}

static void card_path(const dxa_state *s, unsigned card, const char *leaf, char *out, size_t cap)
{
    snprintf(out, cap, "%s/class/sound/card%u/%s", root_of(s, 0), card, leaf);
}

static void sanitize_token(char *dest, size_t cap, const char *src)
{
    if (dest == NULL || cap == 0) return;
    if (src == NULL) src = "";
    size_t out = 0;
    for (const unsigned char *p = (const unsigned char *)src; *p != '\0' && out + 1 < cap; p++) {
        if (isalnum(*p) || *p == '-' || *p == '_')
            dest[out++] = (char)tolower(*p);
        else if ((*p == '.' || *p == ':') && out > 0 && dest[out - 1] != '_')
            dest[out++] = '_';
    }
    while (out > 0 && dest[out - 1] == '_')
        out--;
    if (out == 0)
        snprintf(dest, cap, "card");
    else
        dest[out] = '\0';
}

static int read_text_file(const char *path, char *out, size_t cap)
{
    FILE *file = fopen(path, "r");

    if (file == NULL) return 0;
    out[0] = '\0';
    if (fgets(out, (int)cap, file) != NULL) trim_label(out);
    fclose(file);
    return out[0] != '\0';
}

static void read_card_id(const dxa_state *s, unsigned card, char *out, size_t cap)
{
    char path[512];

    card_path(s, card, "device", path, sizeof(path));
    char target[DXA_TEXT] = "";
    ssize_t length = readlink(path, target, sizeof(target) - 1);
    if (length > 0)
        target[length] = '\0';
    else if (!read_text_file(path, target, sizeof(target)))
        target[0] = '\0';
    if (target[0] != '\0') {
        const char *name = strrchr(target, '/');
        name = name != NULL ? name + 1 : target;
        char raw[DXA_TEXT];
        if (strncmp(name, "pci:", 4) == 0)
            snprintf(raw, sizeof(raw), "pci-%s", name + 4);
        else if (strncmp(name, "pci", 3) != 0 && strchr(name, ':') != NULL)
            snprintf(raw, sizeof(raw), "pci-%s", name);
        else
            snprintf(raw, sizeof(raw), "%s", name);
        sanitize_token(out, cap, raw);
        return;
    }
    card_path(s, card, "id", path, sizeof(path));
    char line[DXA_TEXT] = "";
    if (read_text_file(path, line, sizeof(line)))
        sanitize_token(out, cap, line);
    else
        snprintf(out, cap, "card%u", card);
}

static void detect_presence(const dxa_state *s, unsigned card, int *jack, int *eld)
{
    char path[512];
    char line[DXA_TEXT] = "";

    *jack = 1;
    *eld = 0;
    card_path(s, card, "jack", path, sizeof(path));
    if (read_text_file(path, line, sizeof(line))) *jack = line[0] == '1' || line[0] == 'y';
    card_path(s, card, "eld", path, sizeof(path));
    if (read_text_file(path, line, sizeof(line))) *eld = line[0] == '1' || line[0] == 'y';
}

static dxa_device *old_match(dxa_device *old, uint32_t old_count, const char *name, int direction)
{
    if (old == NULL) return NULL;
    for (uint32_t i = 0; i < old_count && i < DXA_MAX_DEVICES; i++) {
        if (old[i].direction == direction && strcmp(old[i].name, name) == 0) return &old[i];
    }
    return NULL;
}

static dxa_device *new_match(dxa_state *s, const char *name, int direction)
{
    for (uint32_t i = 0; i < s->device_count && i < DXA_MAX_DEVICES; i++) {
        dxa_device *entry = &s->devices[i];
        if (entry->direction == direction && strcmp(entry->name, name) == 0) return entry;
    }
    return NULL;
}

static int has_ci(const char *text, const char *needle)
{
    if (text == NULL || needle == NULL) return 0;
    size_t length = strlen(needle);
    for (const char *p = text; *p != '\0'; p++)
        if (strncasecmp(p, needle, length) == 0) return 1;
    return 0;
}

static void add_device_locked(dxa_state *s, int direction, uint32_t card, uint32_t device, const char *label,
                              dxa_device *old, uint32_t old_count)
{
    if (s->device_count >= DXA_MAX_DEVICES) return;
    char prefix[16];
    snprintf(prefix, sizeof(prefix), "%s", direction == DXA_DIRECTION_PLAYBACK ? "alsa_output" : "alsa_input");
    char card_id[64];
    read_card_id(s, card, card_id, sizeof(card_id));
    int hdmi = has_ci(label, "hdmi");
    char name[DXA_TEXT];
    snprintf(name, sizeof(name), "%s.%s.%u%s", prefix, card_id, device, hdmi ? ".hdmi-stereo" : "");
    if (new_match(s, name, direction) != NULL) return;
    dxa_device *previous = old_match(old, old_count, name, direction);
    dxa_device *entry = &s->devices[s->device_count];
    if (previous != NULL) {
        *entry = *previous;
    } else {
        memset(entry, 0, sizeof(*entry));
        if (s->next_device_id == 0) s->next_device_id = 1;
        entry->id = s->next_device_id++;
        entry->profile = 1;
        entry->channels = 2;
        entry->volume_channels = 2;
        entry->volume[0] = 1.0f;
        entry->volume[1] = 1.0f;
    }
    entry->direction = direction;
    snprintf(entry->hw, sizeof(entry->hw), "hw:%u,%u", card, device);
    dxa_copy_text(entry->card, sizeof(entry->card), card_id);
    dxa_copy_text(entry->name, sizeof(entry->name), name);
    dxa_copy_text(entry->description, sizeof(entry->description),
                  label != NULL && label[0] != '\0' ? label : entry->hw);
    entry->hdmi = hdmi;
    detect_presence(s, card, &entry->jack, &entry->eld);
    entry->port_available = entry->jack;
    entry->active = 1;
    s->device_count++;
    if (s->initialized && previous == NULL) dxa_event_push(s, DXA_EV_DEVICE_ADD, entry->id, direction, 0, 0);
}

static void scan_alsa_devices_locked(dxa_state *s, dxa_device *old, uint32_t old_count)
{
    char path[512];

    snprintf(path, sizeof(path), "%s/asound/pcm", root_of(s, 1));
    FILE *file = fopen(path, "r");
    if (file == NULL) return;
    char line[512];
    while (fgets(line, sizeof(line), file) != NULL) {
        unsigned card = 0;
        unsigned device = 0;
        char label[DXA_TEXT] = "";
        if (sscanf(line, "%u-%u: %255[^:]", &card, &device, label) != 3) continue;
        trim_label(label);
        if (strstr(line, "playback") != NULL)
            add_device_locked(s, DXA_DIRECTION_PLAYBACK, card, device, label, old, old_count);
        if (strstr(line, "capture") != NULL)
            add_device_locked(s, DXA_DIRECTION_CAPTURE, card, device, label, old, old_count);
    }
    fclose(file);
}

static int same_defaults_locked(dxa_state *s, const char *sink, const char *source)
{
    return strcmp(s->default_sink, sink) == 0 && strcmp(s->default_source, source) == 0;
}

void dxa_device_rescan_locked(dxa_state *s)
{
    if (s == NULL) return;
    dxa_device old[DXA_MAX_DEVICES];
    uint32_t old_count = s->device_count;
    if (old_count > DXA_MAX_DEVICES) old_count = DXA_MAX_DEVICES;
    if (old_count > 0) memcpy(old, s->devices, old_count * sizeof(dxa_device));
    char before_sink[DXA_TEXT];
    char before_source[DXA_TEXT];
    dxa_copy_text(before_sink, sizeof(before_sink), s->default_sink);
    dxa_copy_text(before_source, sizeof(before_source), s->default_source);
    s->device_count = 0;
    int fixture = s->config.proc_root[0] != '\0' || s->config.sysfs_root[0] != '\0';
    if ((s->alsa_loaded && s->alsa_ctx != NULL) || fixture) scan_alsa_devices_locked(s, old, old_count);
    for (uint32_t i = 0; i < old_count && i < DXA_MAX_DEVICES; i++) {
        if (new_match(s, old[i].name, old[i].direction) == NULL && s->initialized)
            dxa_event_push(s, DXA_EV_DEVICE_REMOVE, old[i].id, old[i].direction, 0, 0);
    }
    dxa_device_ensure_defaults_locked(s);
    int changed = old_count != s->device_count || !same_defaults_locked(s, before_sink, before_source);
    if (!changed && old_count == s->device_count) {
        for (uint32_t i = 0; i < old_count; i++) {
            dxa_device *current = &s->devices[i];
            if (current->id != old[i].id || strcmp(current->name, old[i].name) != 0 ||
                current->direction != old[i].direction || strcmp(current->hw, old[i].hw) != 0) {
                changed = 1;
                break;
            }
        }
    }
    if (changed || s->version == 0) dxa_bump_version(s);
}

static dxa_device *first_direction_locked(dxa_state *s, int direction)
{
    for (uint32_t i = 0; i < s->device_count && i < DXA_MAX_DEVICES; i++) {
        if (s->devices[i].direction == direction) return &s->devices[i];
    }
    return NULL;
}

void dxa_device_ensure_defaults_locked(dxa_state *s)
{
    if (s == NULL) return;
    if (s->default_sink[0] == '\0' ||
        dxa_device_find_target_locked(s, s->default_sink, DXA_DIRECTION_PLAYBACK) == NULL) {
        dxa_device *sink = first_direction_locked(s, DXA_DIRECTION_PLAYBACK);
        if (sink != NULL)
            dxa_copy_text(s->default_sink, sizeof(s->default_sink), sink->name);
        else
            s->default_sink[0] = '\0';
    }
    if (s->default_source[0] == '\0' ||
        dxa_device_find_target_locked(s, s->default_source, DXA_DIRECTION_CAPTURE) == NULL) {
        dxa_device *source = first_direction_locked(s, DXA_DIRECTION_CAPTURE);
        if (source != NULL)
            dxa_copy_text(s->default_source, sizeof(s->default_source), source->name);
        else
            s->default_source[0] = '\0';
    }
}
