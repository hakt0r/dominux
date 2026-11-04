CC ?= cc
CFLAGS ?= -O2 -fPIC -shared -Wall -Wextra -Werror
WL_CFLAGS ?= -std=c99 -O2 -fPIC -Wall -Wextra -Werror -I.

LIB = libdominux.so
SONAME = libdominux.so.1

PW_OBJECTS = pw.o pw_load.o pw_registry.o pw_params.o pw_action.o pw_json.o pw_levels.o
PW_CFLAGS := $(shell pkg-config --cflags libpipewire-0.3 2>/dev/null)
PW_LIBS := $(shell pkg-config --libs libpipewire-0.3 2>/dev/null)
PW_BASE := $(filter-out -shared,$(CFLAGS)) -pthread

WL_LIB = libdominux-wl.so
WL_SONAME = libdominux-wl.so.1
WL_OBJECTS = wayland.o protocol/wl_bind.o protocol/xdg-shell-protocol.o \
	protocol/fractional-scale-v1-protocol.o protocol/linux-dmabuf-unstable-v1-protocol.o \
	protocol/viewporter-protocol.o protocol/xdg-decoration-unstable-v1-protocol.o

LIBDRM_CFLAGS := $(shell pkg-config --cflags libdrm 2>/dev/null)
ifeq ($(strip $(LIBDRM_CFLAGS)),)
LIBDRM_CFLAGS := -I/usr/include/libdrm
endif

WAYLAND_SCANNER := $(shell command -v wayland-scanner 2>/dev/null)

POPUP_CFLAGS := $(shell pkg-config --cflags gtk+-3.0 webkit2gtk-4.1 2>/dev/null)
POPUP_LIBS := $(shell pkg-config --libs gtk+-3.0 webkit2gtk-4.1 2>/dev/null)
ifeq ($(strip $(POPUP_LIBS)),)
POPUP_DEFS := -DDX_NO_WEBKIT
POPUP_CFLAGS :=
POPUP_LIBS :=
endif

.PHONY: all layout clean

ifneq ($(strip $(PW_LIBS)),)
PW_DEPS = $(PW_OBJECTS)
PW_LINK = $(PW_OBJECTS) -pthread -ldl
endif

all: $(LIB) $(SONAME) $(WL_LIB) $(WL_SONAME)

$(LIB): dominux_shim.c dominux_shim.h $(PW_DEPS)
	$(CC) $(CFLAGS) $(POPUP_DEFS) $(POPUP_CFLAGS) -o $@ dominux_shim.c $(PW_LINK) $(POPUP_LIBS)

$(SONAME): $(LIB)
	ln -sf $(LIB) $@

$(WL_LIB): $(WL_OBJECTS)
	$(CC) -shared -o $@ $(WL_OBJECTS) -ldl

$(WL_SONAME): $(WL_LIB)
	ln -sf $(WL_LIB) $@

pw.o: pw.c pw.h
	$(CC) $(PW_BASE) $(PW_CFLAGS) -c -o $@ pw.c

pw_load.o: pw_load.c pw.h
	$(CC) $(PW_BASE) $(PW_CFLAGS) -c -o $@ pw_load.c

pw_registry.o: pw_registry.c pw.h
	$(CC) $(PW_BASE) $(PW_CFLAGS) -c -o $@ pw_registry.c

pw_params.o: pw_params.c pw.h
	$(CC) $(PW_BASE) $(PW_CFLAGS) -c -o $@ pw_params.c

pw_action.o: pw_action.c pw.h
	$(CC) $(PW_BASE) $(PW_CFLAGS) -c -o $@ pw_action.c

pw_json.o: pw_json.c pw.h
	$(CC) $(PW_BASE) $(PW_CFLAGS) -c -o $@ pw_json.c

pw_levels.o: pw_levels.c pw.h
	$(CC) $(PW_BASE) $(PW_CFLAGS) -c -o $@ pw_levels.c

wayland.o: wayland.c wayland.h protocol/wl_bind.h protocol/xdg-shell-server-protocol.h \
	protocol/fractional-scale-v1-server-protocol.h protocol/linux-dmabuf-unstable-v1-server-protocol.h \
	protocol/viewporter-server-protocol.h protocol/xdg-decoration-unstable-v1-server-protocol.h
	$(CC) $(WL_CFLAGS) -c -o $@ wayland.c

protocol/wl_bind.o: protocol/wl_bind.c protocol/wl_bind.h
	$(CC) $(WL_CFLAGS) -c -o $@ protocol/wl_bind.c

protocol/fractional-scale-v1-protocol.o: protocol/fractional-scale-v1-protocol.c
	$(CC) $(WL_CFLAGS) -Dwl_surface_interface=dxwl_iface_surface -c -o $@ $<

protocol/linux-dmabuf-unstable-v1-protocol.o: protocol/linux-dmabuf-unstable-v1-protocol.c
	$(CC) $(WL_CFLAGS) -Dwl_surface_interface=dxwl_iface_surface \
		-Dwl_buffer_interface=dxwl_iface_buffer -c -o $@ $<

protocol/viewporter-protocol.o: protocol/viewporter-protocol.c
	$(CC) $(WL_CFLAGS) -Dwl_surface_interface=dxwl_iface_surface -c -o $@ $<

protocol/xdg-decoration-unstable-v1-protocol.o: protocol/xdg-decoration-unstable-v1-protocol.c
	$(CC) $(WL_CFLAGS) -Dwl_surface_interface=dxwl_iface_surface -c -o $@ $<

protocol/xdg-shell-protocol.o: protocol/xdg-shell-protocol.c
	$(CC) $(WL_CFLAGS) \
		-Dwl_surface_interface=dxwl_iface_surface \
		-Dwl_seat_interface=dxwl_iface_seat \
		-Dwl_output_interface=dxwl_iface_output \
		-Dwl_resource_post_event=dxwl_dyn_post_event \
		-c -o $@ protocol/xdg-shell-protocol.c

ifneq ($(strip $(WAYLAND_SCANNER)),)
protocol/xdg-shell-protocol.c: protocol/xdg-shell.xml
	$(WAYLAND_SCANNER) private-code $< $@

protocol/xdg-shell-server-protocol.h: protocol/xdg-shell.xml
	$(WAYLAND_SCANNER) server-header $< $@

protocol/fractional-scale-v1-protocol.c protocol/fractional-scale-v1-server-protocol.h: protocol/fractional-scale-v1.xml
	$(WAYLAND_SCANNER) private-code $< protocol/fractional-scale-v1-protocol.c
	$(WAYLAND_SCANNER) server-header $< protocol/fractional-scale-v1-server-protocol.h

protocol/linux-dmabuf-unstable-v1-protocol.c protocol/linux-dmabuf-unstable-v1-server-protocol.h: protocol/linux-dmabuf-unstable-v1.xml
	$(WAYLAND_SCANNER) private-code $< protocol/linux-dmabuf-unstable-v1-protocol.c
	$(WAYLAND_SCANNER) server-header $< protocol/linux-dmabuf-unstable-v1-server-protocol.h

protocol/viewporter-protocol.c protocol/viewporter-server-protocol.h: protocol/viewporter.xml
	$(WAYLAND_SCANNER) private-code $< protocol/viewporter-protocol.c
	$(WAYLAND_SCANNER) server-header $< protocol/viewporter-server-protocol.h

protocol/xdg-decoration-unstable-v1-protocol.c protocol/xdg-decoration-unstable-v1-server-protocol.h: protocol/xdg-decoration-unstable-v1.xml
	$(WAYLAND_SCANNER) private-code $< protocol/xdg-decoration-unstable-v1-protocol.c
	$(WAYLAND_SCANNER) server-header $< protocol/xdg-decoration-unstable-v1-server-protocol.h
endif

layout:
	$(CC) -O2 -Wall -Wextra -Werror $(LIBDRM_CFLAGS) -o layout.bin layout.c
	./layout.bin

clean:
	rm -f $(LIB) $(SONAME) $(WL_LIB) $(WL_SONAME) $(PW_OBJECTS) $(WL_OBJECTS) layout.bin
