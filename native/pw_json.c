#include "pw.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

typedef struct {
    char *data;
    size_t size;
    size_t used;
    int failed;
} dxpw_writer;

static void write_raw(dxpw_writer *writer, const char *text, size_t length)
{
    if (writer->failed) return;
    if (writer->used + length >= writer->size) {
        writer->failed = 1;
        return;
    }
    memcpy(writer->data + writer->used, text, length);
    writer->used += length;
    writer->data[writer->used] = '\0';
}

static void write_text(dxpw_writer *writer, const char *text) { write_raw(writer, text, strlen(text)); }

static void write_format(dxpw_writer *writer, const char *format, ...)
{
    char scratch[256];
    va_list args;
    int length;

    va_start(args, format);
    length = vsnprintf(scratch, sizeof(scratch), format, args);
    va_end(args);
    if (length < 0) {
        writer->failed = 1;
        return;
    }
    if ((size_t)length >= sizeof(scratch)) {
        writer->failed = 1;
        return;
    }
    write_raw(writer, scratch, (size_t)length);
}

static void write_string(dxpw_writer *writer, const char *value)
{
    const unsigned char *cursor = (const unsigned char *)(value == NULL ? "" : value);
    char byte[2] = {0, 0};

    write_text(writer, "\"");
    while (*cursor != '\0') {
        if (*cursor == '"' || *cursor == '\\') {
            byte[0] = '\\';
            write_raw(writer, byte, 1);
        }
        if (*cursor < 0x20)
            write_format(writer, "\\u%04x", *cursor);
        else {
            byte[0] = (char)*cursor;
            write_raw(writer, byte, 1);
        }
        cursor++;
    }
    write_text(writer, "\"");
}

static void write_profile(dxpw_writer *writer, const dxpw_profile *profile)
{
    write_format(writer, "{\"index\":%d,\"name\":", profile->index);
    write_string(writer, profile->name);
    write_text(writer, ",\"description\":");
    write_string(writer, profile->description);
    write_format(writer, ",\"available\":%d}", profile->available);
}

static void write_port(dxpw_writer *writer, const dxpw_port *port)
{
    write_format(writer, "{\"index\":%d,\"direction\":%d,\"device\":%d,\"name\":", port->index, port->direction,
                 port->device);
    write_string(writer, port->name);
    write_text(writer, ",\"description\":");
    write_string(writer, port->description);
    write_format(writer, ",\"available\":%d,\"active\":%s}", port->available, port->active ? "true" : "false");
}

static void write_device(dxpw_writer *writer, const dxpw_device *device)
{
    uint32_t index;

    write_format(writer, "{\"id\":%u,\"name\":", device->id);
    write_string(writer, device->name);
    write_text(writer, ",\"description\":");
    write_string(writer, device->description);
    write_text(writer, ",\"class\":");
    write_string(writer, device->klass);
    write_text(writer, ",\"formFactor\":");
    write_string(writer, device->form_factor);
    write_format(writer, ",\"profile\":%d,\"profiles\":[", device->profile);
    for (index = 0; index < device->n_profiles; index++) {
        if (index > 0) write_text(writer, ",");
        write_profile(writer, &device->profiles[index]);
    }
    write_text(writer, "],\"ports\":[");
    for (index = 0; index < device->n_ports; index++) {
        if (index > 0) write_text(writer, ",");
        write_port(writer, &device->ports[index]);
    }
    write_text(writer, "]}");
}

static void write_node(dxpw_writer *writer, const dxpw_node *node)
{
    unsigned milli;

    write_format(writer, "{\"id\":%u,\"name\":", node->id);
    write_string(writer, node->name);
    write_text(writer, ",\"description\":");
    write_string(writer, node->description);
    write_text(writer, ",\"class\":");
    write_string(writer, node->klass);
    write_text(writer, ",\"app\":");
    write_string(writer, node->app);
    write_text(writer, ",\"media\":");
    write_string(writer, node->media);
    /* Never printf a float here: a German locale writes 1,0000 and breaks both
       the JSON and the parser. Emit integer milli-units with a literal dot. */
    milli = (unsigned)(node->volume * 1000.0f + 0.5f);
    write_format(writer, ",\"volume\":%u.%03u,\"mute\":%s,\"channels\":%u,\"state\":%d,\"device\":%u}", milli / 1000u,
                 milli % 1000u, node->mute || node->soft_mute ? "true" : "false", node->channels, node->state,
                 node->device);
}

int dxpw_snapshot_json(dxpw *self, char *out, size_t size)
{
    dxpw_writer writer = {out, size, 0, 0};
    uint32_t index;
    uint32_t count = 0;

    write_text(&writer, "{\"sink\":");
    write_string(&writer, self->default_sink);
    write_text(&writer, ",\"source\":");
    write_string(&writer, self->default_source);
    write_text(&writer, ",\"devices\":[");
    for (index = 0; index < DXPW_MAX_DEVICES; index++) {
        if (self->devices[index] == NULL) continue;
        if (count > 0) write_text(&writer, ",");
        write_device(&writer, self->devices[index]);
        count += 1;
    }
    write_text(&writer, "],\"nodes\":[");
    count = 0;
    for (index = 0; index < DXPW_MAX_NODES; index++) {
        if (self->nodes[index] == NULL) continue;
        if (count > 0) write_text(&writer, ",");
        write_node(&writer, self->nodes[index]);
        count += 1;
    }
    write_text(&writer, "]}");
    if (writer.failed) return -1;
    return (int)writer.used;
}

int dxpw_snapshot(void)
{
    dxpw *self = &dxpw_global;
    int length = 0;

    pthread_mutex_lock(&self->lock);
    if (!self->open) {
        pthread_mutex_unlock(&self->lock);
        return -1;
    }
    if (self->version != self->seen) {
        length = dxpw_snapshot_json(self, self->buffer, sizeof(self->buffer));
        if (length >= 0) self->seen = self->version;
    }
    pthread_mutex_unlock(&self->lock);
    return length;
}

void *dxpw_buffer(void) { return dxpw_global.buffer; }
