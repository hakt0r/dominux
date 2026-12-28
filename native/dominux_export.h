#ifndef DOMINUX_EXPORT_H
#define DOMINUX_EXPORT_H

#if defined(__GNUC__) || defined(__clang__)
#define DX_EXPORT __attribute__((visibility("default")))
#else
#define DX_EXPORT
#endif

#endif
