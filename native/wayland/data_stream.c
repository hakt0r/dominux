#include "internal.h"
struct dxwl_data_token *token_new(int fd, int32_t client_id, int32_t source_id)
{
    struct dxwl_data_token *entry = calloc(1, sizeof(*entry));
    int flags;
    if (entry == NULL)
        return NULL;
    flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0)
        fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    entry->token = host.next_token++;
    entry->client_id = client_id;
    entry->source_id = source_id;
    entry->fd = fd;
    entry->next = host.tokens;
    host.tokens = entry;
    return entry;
}
void token_free(struct dxwl_data_token *entry)
{
    if (entry == NULL)
        return;
    unlink_token(entry);
    if (entry->fd >= 0)
        close(entry->fd);
    free(entry->data);
    free(entry);
}
void token_cleanup_client(int32_t client_id)
{
    struct dxwl_data_token *entry = host.tokens;
    while (entry != NULL) {
        struct dxwl_data_token *next = entry->next;
        if (client_id > 0 && entry->client_id == client_id)
            token_free(entry);
        entry = next;
    }
}
void token_cleanup_source(int32_t source_id)
{
    struct dxwl_data_token *entry = host.tokens;
    while (entry != NULL) {
        struct dxwl_data_token *next = entry->next;
        if (source_id > 0 && entry->source_id == source_id)
            token_free(entry);
        entry = next;
    }
}
void token_pump(struct dxwl_data_token *entry, size_t *budget)
{
    while (entry->offset < entry->length && *budget > 0) {
        size_t left = entry->length - entry->offset;
        size_t count = left < *budget ? left : *budget;
        ssize_t written = write(entry->fd, entry->data + entry->offset, count);
        if (written < 0) {
            if (errno == EINTR)
                continue;
            if (errno == EAGAIN || errno == EWOULDBLOCK)
                return;
            token_free(entry);
            return;
        }
        if (written == 0)
            return;
        entry->offset += (size_t)written;
        *budget -= (size_t)written;
    }
    if (entry->complete && entry->offset >= entry->length)
        token_free(entry);
}
static int token_append(struct dxwl_data_token *entry, const char *data, int32_t len)
{
    unsigned char *grown;
    if (len < 0 || (data == NULL && len > 0))
        return DXWL_ERR;
    if (len == 0)
        return DXWL_OK;
    if (entry->offset > 0) {
        size_t remaining = entry->length - entry->offset;
        if (remaining > 0)
            memmove(entry->data, entry->data + entry->offset, remaining);
        entry->length = remaining;
        entry->offset = 0;
    }
    grown = realloc(entry->data, entry->length + (size_t)len);
    if (grown == NULL)
        return DXWL_ERR;
    entry->data = grown;
    memcpy(entry->data + entry->length, data, (size_t)len);
    entry->length += (size_t)len;
    return DXWL_OK;
}
int dxwl_data_supply(int32_t token, const char *data, int32_t len)
{
    struct dxwl_data_token *entry = find_token(token);
    size_t budget = DXWL_DATA_PUMP_BYTES;
    if (entry == NULL)
        return DXWL_ERR;
    if (token_append(entry, data, len) != DXWL_OK) {
        token_free(entry);
        return DXWL_ERR;
    }
    entry->complete = 1;
    token_pump(entry, &budget);
    return DXWL_OK;
}
int dxwl_data_supply_begin(int32_t token)
{
    struct dxwl_data_token *entry = find_token(token);
    if (entry == NULL)
        return DXWL_ERR;
    entry->complete = 0;
    return DXWL_OK;
}
int dxwl_data_supply_chunk(int32_t token, const char *data, int32_t len)
{
    struct dxwl_data_token *entry = find_token(token);
    size_t budget = DXWL_DATA_PUMP_BYTES;
    if (entry == NULL)
        return DXWL_ERR;
    if (token_append(entry, data, len) != DXWL_OK) {
        token_free(entry);
        return DXWL_ERR;
    }
    token_pump(entry, &budget);
    return DXWL_OK;
}
int dxwl_data_supply_end(int32_t token)
{
    struct dxwl_data_token *entry = find_token(token);
    size_t budget = DXWL_DATA_PUMP_BYTES;
    if (entry == NULL)
        return DXWL_ERR;
    entry->complete = 1;
    token_pump(entry, &budget);
    return DXWL_OK;
}
int dxwl_data_pump(void)
{
    struct dxwl_data_token *entry;
    size_t budget = DXWL_DATA_PUMP_BYTES;
    if (host.display == NULL)
        return DXWL_ERR;
    for (entry = host.tokens; entry != NULL && budget > 0;) {
        struct dxwl_data_token *next = entry->next;
        token_pump(entry, &budget);
        entry = next;
    }
    return DXWL_OK;
}
char *source_text_of(struct dxwl_data_source *source)
{
    size_t total = 1;
    size_t used = 0;
    char *text;
    int index;
    if (source == NULL)
        return NULL;
    for (index = 0; index < source->mime_count; index++)
        total += strlen(source->mimes[index]) + 1;
    text = malloc(total);
    if (text == NULL)
        return NULL;
    for (index = 0; index < source->mime_count; index++) {
        size_t length = strlen(source->mimes[index]);
        if (index > 0)
            text[used++] = '\n';
        memcpy(text + used, source->mimes[index], length);
        used += length;
    }
    text[used] = '\0';
    return text;
}
void emit_source_mime_chunks(int32_t type, int32_t offer, int32_t seat, struct dxwl_data_source *source)
{
    char *text = source_text_of(source);
    size_t length;
    size_t at = 0;
    if (text == NULL)
        return;
    length = strlen(text);
    while (at < length) {
        char chunk[DXWL_TEXT];
        size_t count = length - at;
        if (count > DXWL_TEXT - 1)
            count = DXWL_TEXT - 1;
        memcpy(chunk, text + at, count);
        chunk[count] = '\0';
        emit_mime_event(type, offer, seat, chunk);
        at += count;
    }
    free(text);
}
