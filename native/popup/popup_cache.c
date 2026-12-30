#define _GNU_SOURCE

#include "popup_internal.h"

#define DX_CACHE_ENTRIES 16
#define DX_CACHE_BYTES ((size_t)48 * 1024 * 1024)

struct dx_cache_entry {
    char *html;
    int width;
    int height;
    cairo_surface_t *surface;
    size_t bytes;
    gint64 stamp;
    struct dx_cache_entry *next;
};

struct dx_prefetch_item {
    char *html;
    int width;
    int height;
    struct dx_prefetch_item *next;
};

static struct dx_cache_entry *dx_cache_head;
static int dx_cache_count;
static size_t dx_cache_bytes;
static gint64 dx_cache_clock;
static struct dx_prefetch_item *dx_prefetch_head;
static struct dx_prefetch_item *dx_prefetch_tail;
static int dx_prefetch_busy;
static char *dx_prefetch_html;
static int dx_prefetch_width;
static int dx_prefetch_height;

int dx_html_same(const char *a, const char *b)
{
    const char *tail;
    const char *mine;

    if (a == NULL || b == NULL) return 0;
    if (strcmp(a, b) == 0) return 1;
    mine = dx_after_seq(a);
    tail = dx_after_seq(b);
    if (mine == NULL || tail == NULL) return 0;
    return (size_t)(mine - a) == (size_t)(tail - b) && strncmp(a, b, (size_t)(tail - b)) == 0 && strcmp(mine, tail) == 0;
}

static size_t dx_surface_bytes(cairo_surface_t *surface)
{
    if (surface == NULL) return 0;
    if (!dx_surface_image(surface)) return 0;
    return (size_t)cairo_image_surface_get_stride(surface) * (size_t)cairo_image_surface_get_height(surface);
}

static struct dx_cache_entry *dx_cache_find(const char *html, int width, int height)
{
    struct dx_cache_entry *entry = dx_cache_head;

    while (entry != NULL) {
        if (entry->width == width && entry->height == height && dx_html_same(entry->html, html)) return entry;
        entry = entry->next;
    }
    return NULL;
}

int dx_cache_has(const char *html, int width, int height)
{
    return html != NULL && dx_cache_find(html, width, height) != NULL;
}

cairo_surface_t *dx_cache_take(const char *html, int width, int height)
{
    struct dx_cache_entry *entry;

    if (html == NULL) return NULL;
    entry = dx_cache_find(html, width, height);
    if (entry == NULL) return NULL;
    entry->stamp = ++dx_cache_clock;
    return cairo_surface_reference(entry->surface);
}

static void dx_cache_remove(struct dx_cache_entry **link)
{
    struct dx_cache_entry *entry = *link;

    *link = entry->next;
    dx_cache_count -= 1;
    dx_cache_bytes -= entry->bytes;
    free(entry->html);
    if (entry->surface != NULL) cairo_surface_destroy(entry->surface);
    free(entry);
}

static void dx_cache_evict(size_t incoming)
{
    while (dx_cache_head != NULL && (dx_cache_count >= DX_CACHE_ENTRIES || dx_cache_bytes + incoming > DX_CACHE_BYTES)) {
        struct dx_cache_entry **oldest = &dx_cache_head;
        struct dx_cache_entry **link = &dx_cache_head;
        while (*link != NULL) {
            if ((*link)->stamp < (*oldest)->stamp) oldest = link;
            link = &(*link)->next;
        }
        dx_cache_remove(oldest);
    }
}

void dx_cache_store(const char *html, int width, int height, cairo_surface_t *surface)
{
    struct dx_cache_entry *entry;
    size_t bytes;

    if (html == NULL || surface == NULL) return;
    bytes = dx_surface_bytes(surface);
    if (bytes == 0) return;
    entry = dx_cache_find(html, width, height);
    if (entry != NULL) {
        dx_cache_bytes -= entry->bytes;
        cairo_surface_destroy(entry->surface);
        entry->surface = cairo_surface_reference(surface);
        entry->bytes = bytes;
        entry->stamp = ++dx_cache_clock;
        dx_cache_bytes += bytes;
        return;
    }
    if (bytes > DX_CACHE_BYTES) return;
    dx_cache_evict(bytes);
    entry = calloc(1, sizeof(*entry));
    if (entry == NULL) return;
    entry->html = strdup(html);
    if (entry->html == NULL) {
        free(entry);
        return;
    }
    entry->width = width;
    entry->height = height;
    entry->surface = cairo_surface_reference(surface);
    entry->bytes = bytes;
    entry->stamp = ++dx_cache_clock;
    entry->next = dx_cache_head;
    dx_cache_head = entry;
    dx_cache_count += 1;
    dx_cache_bytes += bytes;
}

void dx_cache_clear(void)
{
    while (dx_cache_head != NULL) dx_cache_remove(&dx_cache_head);
    dx_cache_clock = 0;
}

int dx_cache_adopt(const char *html, int width, int height)
{
    cairo_surface_t *surface;

    if (dx_window == NULL || dx_target_width != width || dx_target_height != height) return 0;
    surface = dx_cache_take(html, width, height);
    if (surface == NULL) return 0;
    if (dx_surface_width(surface) != width || dx_surface_height(surface) != height) {
        cairo_surface_destroy(surface);
        return 0;
    }
    dx_prefetch_release(html, width, height);
    dx_pending_show = 0;
    dx_show_ready = 0;
    dx_show_timer_stop();
    dx_document_load(html, width, height, 1, 0);
    dx_surface_store(surface);
    dx_show_now();
    dx_request_focus();
    return 1;
}

int dx_prefetch_current(void)
{
    return dx_prefetch_busy && dx_prefetch_html != NULL &&
           dx_document_is(dx_prefetch_html, dx_prefetch_width, dx_prefetch_height);
}

int dx_prefetch_ready(const char *html, int width, int height)
{
    if (!dx_prefetch_busy || dx_prefetch_html == NULL) return 0;
    if (dx_prefetch_width != width || dx_prefetch_height != height) return 0;
    if (!dx_html_same(dx_prefetch_html, html)) return 0;
    dx_prefetch_cancel();
    return 1;
}

void dx_prefetch_cancel(void)
{
    dx_prefetch_busy = 0;
    free(dx_prefetch_html);
    dx_prefetch_html = NULL;
    dx_prefetch_width = 0;
    dx_prefetch_height = 0;
}

static void dx_prefetch_enqueue(const char *html, int width, int height)
{
    struct dx_prefetch_item *item;
    struct dx_prefetch_item *existing = dx_prefetch_head;

    if (html == NULL || width <= 0 || height <= 0) return;
    if (dx_prefetch_busy && dx_prefetch_width == width && dx_prefetch_height == height &&
        dx_html_same(dx_prefetch_html, html))
        return;
    while (existing != NULL) {
        if (existing->width == width && existing->height == height && dx_html_same(existing->html, html)) return;
        existing = existing->next;
    }
    item = calloc(1, sizeof(*item));
    if (item == NULL) return;
    item->html = strdup(html);
    if (item->html == NULL) {
        free(item);
        return;
    }
    item->width = width;
    item->height = height;
    if (dx_prefetch_tail == NULL)
        dx_prefetch_head = item;
    else
        dx_prefetch_tail->next = item;
    dx_prefetch_tail = item;
}

void dx_prefetch_release(const char *html, int width, int height)
{
    char *held = NULL;
    int width_held;
    int height_held;
    int same;

    if (!dx_prefetch_busy) return;
    width_held = dx_prefetch_width;
    height_held = dx_prefetch_height;
    same = html != NULL && width_held == width && height_held == height && dx_html_same(dx_prefetch_html, html);
    if (!same && dx_prefetch_html != NULL) held = strdup(dx_prefetch_html);
    dx_prefetch_cancel();
    if (held == NULL) return;
    dx_prefetch_enqueue(held, width_held, height_held);
    free(held);
}

static void dx_prefetch_start(const char *html, int width, int height)
{
    if (dx_view == NULL && dx_window == NULL && dx_build_window(width, height) < 0) return;
    if (dx_window == NULL) return;
    dx_apply_geometry(0, 0, width, height);
    gtk_widget_hide(dx_window);
    dx_prefetch_busy = 1;
    dx_prefetch_html = strdup(html);
    dx_prefetch_width = width;
    dx_prefetch_height = height;
    if (dx_prefetch_html == NULL) {
        dx_prefetch_cancel();
        return;
    }
    dx_document_load(html, width, height, 1, 1);
}

void dx_prefetch_pump(void)
{
    struct dx_prefetch_item *item;

    while (dx_prefetch_head != NULL) {
        if (dx_window_visible() || dx_is_open()) return;
        item = dx_prefetch_head;
        dx_prefetch_head = item->next;
        if (dx_prefetch_head == NULL) dx_prefetch_tail = NULL;
        if (!dx_cache_has(item->html, item->width, item->height)) {
            dx_prefetch_start(item->html, item->width, item->height);
            free(item->html);
            free(item);
            return;
        }
        free(item->html);
        free(item);
    }
}

static gboolean dx_prefetch_idle(gpointer data)
{
    (void)data;
    dx_prefetch_pump();
    return G_SOURCE_REMOVE;
}

void dx_prefetch_pump_soon(void) { g_idle_add(dx_prefetch_idle, NULL); }

void dx_prefetch_queue_clear(void)
{
    struct dx_prefetch_item *item = dx_prefetch_head;

    while (item != NULL) {
        struct dx_prefetch_item *next = item->next;
        free(item->html);
        free(item);
        item = next;
    }
    dx_prefetch_head = NULL;
    dx_prefetch_tail = NULL;
    dx_prefetch_cancel();
}

void dx_prefetch_window(const struct dx_job *job)
{
    if (job == NULL || job->html == NULL || job->width <= 0 || job->height <= 0) return;
    if (dx_cache_has(job->html, job->width, job->height)) return;
    if (dx_window_visible() || dx_pending_show != 0 || dx_prefetch_busy) {
        dx_prefetch_enqueue(job->html, job->width, job->height);
        return;
    }
    dx_prefetch_start(job->html, job->width, job->height);
}
