#include "icon.h"

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(__GNUC__) || defined(__clang__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wconversion"
#pragma GCC diagnostic ignored "-Wimplicit-fallthrough"
#pragma GCC diagnostic ignored "-Wsign-compare"
#pragma GCC diagnostic ignored "-Wunused-function"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#pragma GCC diagnostic ignored "-Wunused-variable"
#pragma GCC diagnostic ignored "-Wtype-limits"
#pragma GCC diagnostic ignored "-Wstringop-truncation"
#pragma GCC diagnostic ignored "-Wformat-truncation"
#endif
#define STB_IMAGE_IMPLEMENTATION
#define STBI_NO_STDIO
#define STBI_NO_THREAD_LOCALS
#define STBI_ONLY_JPEG
#define STBI_ONLY_GIF
#define STBI_ONLY_BMP
#include "../vendor/stb_image/stb_image.h"

#define NANOSVG_IMPLEMENTATION
#include "../vendor/nanosvg/nanosvg.h"

#define NANOSVGRAST_IMPLEMENTATION
#include "../vendor/nanosvg/nanosvgrast.h"

#if defined(__GNUC__) || defined(__clang__)
#pragma GCC diagnostic pop
#endif
#define DXICON_DEFAULT_SIDE 512
#define DXICON_DEFAULT_PIXELS 1000000
#define DXICON_MAX_INPUT (8 * 1024 * 1024)
#define DXICON_MAX_SIDE 4096
#define DXICON_MAX_PIXELS 16000000
#define DXICON_BYTES_PER_PIXEL 4

enum dxicon_format { DXICON_FMT_UNKNOWN, DXICON_FMT_JPEG, DXICON_FMT_GIF, DXICON_FMT_BMP, DXICON_FMT_SVG };

static unsigned char *dxicon_pixels;
static int dxicon_w;
static int dxicon_h;
static char dxicon_message[256];

static void dxicon_clear_result(void)
{
    free(dxicon_pixels);
    dxicon_pixels = NULL;
    dxicon_w = 0;
    dxicon_h = 0;
}

static int dxicon_fail(int code, const char *message)
{
    dxicon_clear_result();
    snprintf(dxicon_message, sizeof(dxicon_message), "%s", message);
    return code;
}

static int dxicon_publish(unsigned char *pixels, int width, int height)
{
    dxicon_pixels = pixels;
    dxicon_w = width;
    dxicon_h = height;
    dxicon_message[0] = '\0';
    return DXICON_OK;
}

static int dxicon_same(const char *left, const char *right)
{
    size_t index = 0;

    while (left[index] != '\0' && right[index] != '\0') {
        char a = left[index];
        char b = right[index];
        if (a >= 'A' && a <= 'Z') a = (char)(a - 'A' + 'a');
        if (b >= 'A' && b <= 'Z') b = (char)(b - 'A' + 'a');
        if (a != b) return 0;
        index++;
    }
    return left[index] == '\0' && right[index] == '\0';
}

static enum dxicon_format dxicon_format_of(const char *name)
{
    if (name == NULL || name[0] == '\0') return DXICON_FMT_UNKNOWN;
    if (dxicon_same(name, "jpeg") || dxicon_same(name, "jpg")) return DXICON_FMT_JPEG;
    if (dxicon_same(name, "gif")) return DXICON_FMT_GIF;
    if (dxicon_same(name, "bmp")) return DXICON_FMT_BMP;
    if (dxicon_same(name, "svg")) return DXICON_FMT_SVG;
    return DXICON_FMT_UNKNOWN;
}

static enum dxicon_format dxicon_sniff(const unsigned char *bytes, int length)
{
    if (length >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff) return DXICON_FMT_JPEG;
    if (length >= 6 && memcmp(bytes, "GIF87a", 6) == 0) return DXICON_FMT_GIF;
    if (length >= 6 && memcmp(bytes, "GIF89a", 6) == 0) return DXICON_FMT_GIF;
    if (length >= 2 && bytes[0] == 'B' && bytes[1] == 'M') return DXICON_FMT_BMP;
    int at = 0;
    if (length >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf) at = 3;
    while (at < length && (bytes[at] == ' ' || bytes[at] == '\t' || bytes[at] == '\r' || bytes[at] == '\n'))
        at++;
    if (at + 4 <= length && memcmp(bytes + at, "<svg", 4) == 0) return DXICON_FMT_SVG;
    if (at + 5 <= length && memcmp(bytes + at, "<?xml", 5) == 0) return DXICON_FMT_SVG;
    return DXICON_FMT_UNKNOWN;
}

static int dxicon_bounds(int max_side, int max_pixels, int *side, int *pixels)
{
    *side = max_side > 0 ? max_side : DXICON_DEFAULT_SIDE;
    *pixels = max_pixels > 0 ? max_pixels : DXICON_DEFAULT_PIXELS;
    if (*side > DXICON_MAX_SIDE) *side = DXICON_MAX_SIDE;
    if (*pixels > DXICON_MAX_PIXELS) *pixels = DXICON_MAX_PIXELS;
    return 0;
}

static int dxicon_within(int width, int height, int max_side, int max_pixels)
{
    if (width <= 0 || height <= 0) return 0;
    if (width > max_side || height > max_side) return 0;
    return (int64_t)width * (int64_t)height <= (int64_t)max_pixels;
}

static int dxicon_decode_raster(const unsigned char *bytes, int length, int max_side, int max_pixels)
{
    int width = 0;
    int height = 0;
    int components = 0;

    if (!stbi_info_from_memory(bytes, length, &width, &height, &components))
        return dxicon_fail(DXICON_FORMAT, "malformed raster image");
    if (!dxicon_within(width, height, max_side, max_pixels))
        return dxicon_fail(DXICON_LIMIT, "image exceeds size limits");
    unsigned char *rgba = stbi_load_from_memory(bytes, length, &width, &height, &components, 4);
    if (rgba == NULL) {
        const char *reason = stbi_failure_reason();
        return dxicon_fail(DXICON_FORMAT, reason != NULL ? reason : "raster decode failed");
    }
    if (!dxicon_within(width, height, max_side, max_pixels)) {
        free(rgba);
        return dxicon_fail(DXICON_LIMIT, "image exceeds size limits");
    }
    return dxicon_publish(rgba, width, height);
}

static int dxicon_svg_size(const NSVGimage *image, int target, int max_side, int max_pixels, int *out_width,
                           int *out_height, float *out_scale)
{
    double width = (double)image->width;
    double height = (double)image->height;
    if (!(width > 0.0) || !(height > 0.0)) return DXICON_FORMAT;
    double scale = target > 0 ? (double)target / (width > height ? width : height) : 1.0;
    double fit = (double)max_side / (width > height ? width : height);
    if (scale > fit) scale = fit;
    double pixel_scale = sqrt((double)max_pixels / (width * height));
    if (scale > pixel_scale) scale = pixel_scale;
    if (!(scale > 0.0)) return DXICON_LIMIT;
    int w = (int)floor(width * scale + 0.5);
    int h = (int)floor(height * scale + 0.5);
    if (w < 1) w = 1;
    if (h < 1) h = 1;
    while (w > max_side || h > max_side || (int64_t)w * (int64_t)h > (int64_t)max_pixels) {
        scale *= 0.9;
        w = (int)floor(width * scale + 0.5);
        h = (int)floor(height * scale + 0.5);
        if (w < 1) w = 1;
        if (h < 1) h = 1;
        if (scale < 1e-6) return DXICON_LIMIT;
    }
    *out_width = w;
    *out_height = h;
    *out_scale = (float)scale;
    return DXICON_OK;
}

static int dxicon_decode_svg(const unsigned char *bytes, int length, int target, int max_side, int max_pixels)
{
    char *copy = (char *)malloc((size_t)length + 1);

    if (copy == NULL) return dxicon_fail(DXICON_MEMORY, "out of memory");
    memcpy(copy, bytes, (size_t)length);
    copy[length] = '\0';
    NSVGimage *image = nsvgParse(copy, "px", 96.0f);
    free(copy);
    if (image == NULL) return dxicon_fail(DXICON_FORMAT, "malformed SVG");
    int width = 0;
    int height = 0;
    float scale = 1.0f;
    int code = dxicon_svg_size(image, target, max_side, max_pixels, &width, &height, &scale);
    if (code != DXICON_OK) {
        const int saved = code;
        nsvgDelete(image);
        return dxicon_fail(saved, "SVG exceeds size limits");
    }
    NSVGrasterizer *rast = nsvgCreateRasterizer();
    if (rast == NULL) {
        nsvgDelete(image);
        return dxicon_fail(DXICON_MEMORY, "out of memory");
    }
    unsigned char *rgba = (unsigned char *)calloc((size_t)width * (size_t)height * DXICON_BYTES_PER_PIXEL, 1);
    if (rgba == NULL) {
        nsvgDeleteRasterizer(rast);
        nsvgDelete(image);
        return dxicon_fail(DXICON_MEMORY, "out of memory");
    }
    nsvgRasterize(rast, image, 0.0f, 0.0f, scale, rgba, width, height, width * DXICON_BYTES_PER_PIXEL);
    nsvgDeleteRasterizer(rast);
    nsvgDelete(image);
    return dxicon_publish(rgba, width, height);
}

int dxicon_abi(void) { return DXICON_ABI_VERSION; }

int dxicon_decode(const void *data, int length, const char *format, int target, int max_side, int max_pixels)
{
    dxicon_clear_result();
    if (data == NULL || length <= 0) return dxicon_fail(DXICON_INPUT, "empty image data");
    if (length > DXICON_MAX_INPUT) return dxicon_fail(DXICON_INPUT, "image data too large");
    int side = 0;
    int pixels = 0;
    dxicon_bounds(max_side, max_pixels, &side, &pixels);
    const unsigned char *bytes = (const unsigned char *)data;
    enum dxicon_format kind = dxicon_format_of(format);
    if (kind == DXICON_FMT_UNKNOWN && (format == NULL || format[0] == '\0')) kind = dxicon_sniff(bytes, length);
    switch (kind) {
    case DXICON_FMT_JPEG:
    case DXICON_FMT_GIF:
    case DXICON_FMT_BMP:
        return dxicon_decode_raster(bytes, length, side, pixels);
    case DXICON_FMT_SVG:
        return dxicon_decode_svg(bytes, length, target, side, pixels);
    case DXICON_FMT_UNKNOWN:
    default:
        return dxicon_fail(DXICON_FORMAT, "unsupported image format");
    }
}

int dxicon_width(void) { return dxicon_w; }

int dxicon_height(void) { return dxicon_h; }

const unsigned char *dxicon_data(void) { return dxicon_pixels; }

const char *dxicon_error(void) { return dxicon_message; }
