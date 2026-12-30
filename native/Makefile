CC ?= cc
AR ?= ar
STRIP ?= strip
CFLAGS ?= -O2 -fPIC -fvisibility=hidden -ffunction-sections -fdata-sections \
	-fno-ident -ffile-prefix-map=$(CURDIR)=. -fdebug-prefix-map=$(CURDIR)=. \
	-Wall -Wextra -Werror
WL_CFLAGS ?= -std=c99 -O2 -fPIC -fvisibility=hidden -ffunction-sections -fdata-sections \
	-fno-ident -ffile-prefix-map=$(CURDIR)=. -fdebug-prefix-map=$(CURDIR)=. \
	-Wall -Wextra -Werror -I. -Ivendor/wayland/include -Ivendor/libffi/include
WAYLAND_VENDOR_CFLAGS = -std=c99 -D_GNU_SOURCE -O2 -fPIC -fvisibility=hidden \
	-ffunction-sections -fdata-sections -fno-ident -ffile-prefix-map=$(CURDIR)=. \
	-fdebug-prefix-map=$(CURDIR)=. -Wno-unused-parameter -Wno-missing-prototypes
POPUP_CFLAGS ?= $(CFLAGS)
AUDIO_CFLAGS ?= $(CFLAGS) -std=c11 -I.
BT_CFLAGS ?= $(CFLAGS) -std=c11 -I.
ICON_CFLAGS ?= $(CFLAGS) -std=c11 -I.

BUILD ?= build
ARFLAGS := rcsD
comma := ,
FEATURES ?= wayland popup audio bt icon
FEATURES := $(subst $(comma), ,$(FEATURES))

LIB = libdominux.so
SONAME = libdominux.so.1

WL_LIB = libdominux-wl.so
WL_SONAME = libdominux-wl.so.1

POPUP_LIB = libdominux-popup.so
POPUP_SONAME = libdominux-popup.so.1

AUDIO_LIB = libdominux-audio.so
AUDIO_SONAME = libdominux-audio.so.1

BT_LIB = libdominux-bt.so
BT_SONAME = libdominux-bt.so.1

ICON_LIB = libdominux-icon.so
ICON_SONAME = libdominux-icon.so.1

LDFLAGS_COMMON = -shared -Wl,--as-needed -Wl,-z,relro,-z,now -Wl,-z,defs \
	-Wl,--exclude-libs,ALL -Wl,--gc-sections -Wl,--build-id=sha1

PW_PC := $(shell pkg-config --exists libpipewire-0.3 2>/dev/null && echo yes)
PW_CFLAGS := $(shell pkg-config --cflags libpipewire-0.3 2>/dev/null)
ifneq ($(strip $(PW_PC)),)
PW_OBJECTS = $(BUILD)/pw.o $(BUILD)/pw_load.o $(BUILD)/pw_registry.o \
	$(BUILD)/pw_params.o $(BUILD)/pw_action.o $(BUILD)/pw_json.o \
	$(BUILD)/pw_levels.o
PW_LINK = -pthread -ldl
endif

WAYLAND_MODULES = activation buffers capture capture_frame commands compositor \
	constraints core cursor_shape data data_device data_dnd data_primary data_stream \
	dmabuf dmabuf_config decoration events icon idle input input_extra input_method \
	input_panel interfaces interfaces_ext interfaces_m4 layer output presentation \
	screencopy seat shm start subsurface surface syncobj text_input text_input_cmds \
	toplevel xdg xdg_output
WAYLAND_WL_SOURCES = wayland-util wayland-server wayland-shm event-loop \
	connection wayland-os wayland-protocol
WAYLAND_WL_OBJECTS = $(addprefix $(BUILD)/vendor/wayland/,$(addsuffix .o,$(WAYLAND_WL_SOURCES)))
WAYLAND_FFI_SOURCES = prep_cif types raw_api java_raw_api closures tramp x86/ffi64 \
	x86/ffiw64
WAYLAND_FFI_OBJECTS = $(addprefix $(BUILD)/vendor/libffi/,$(addsuffix .o,$(WAYLAND_FFI_SOURCES))) \
	$(BUILD)/vendor/libffi/x86/unix64.o $(BUILD)/vendor/libffi/x86/win64.o

WL_OBJECTS = $(addprefix $(BUILD)/wayland/,$(addsuffix .o,$(WAYLAND_MODULES))) \
	$(BUILD)/protocol/xdg-shell-protocol.o \
	$(BUILD)/protocol/fractional-scale-v1-protocol.o \
	$(BUILD)/protocol/linux-dmabuf-unstable-v1-protocol.o \
	$(BUILD)/protocol/viewporter-protocol.o \
	$(BUILD)/protocol/xdg-decoration-unstable-v1-protocol.o

LIBDRM_CFLAGS := $(shell pkg-config --cflags libdrm 2>/dev/null)
ifeq ($(strip $(LIBDRM_CFLAGS)),)
LIBDRM_CFLAGS := -I/usr/include/libdrm
endif

WAYLAND_SCANNER := $(shell command -v wayland-scanner 2>/dev/null)

POPUP_PC := $(shell pkg-config --exists gtk+-3.0 webkit2gtk-4.1 2>/dev/null && echo yes)
POPUP_PKG_CFLAGS := $(shell pkg-config --cflags gtk+-3.0 webkit2gtk-4.1 2>/dev/null)
POPUP_PKG_LIBS := $(shell pkg-config --libs gtk+-3.0 webkit2gtk-4.1 2>/dev/null)
POPUP_OBJECTS = $(BUILD)/popup.o $(BUILD)/popup_document.o $(BUILD)/popup_window.o \
	$(BUILD)/popup_focus.o $(BUILD)/popup_input.o $(BUILD)/popup_snapshot.o $(BUILD)/popup_cache.o

AUDIO_OBJECTS = $(BUILD)/audio/audio.o $(BUILD)/audio/audio_device.o $(BUILD)/audio/audio_device_scan.o \
	$(BUILD)/audio/audio_engine.o $(BUILD)/audio/audio_stream.o \
	$(BUILD)/audio/audio_worker.o $(BUILD)/audio/audio_alsa.o \
	$(BUILD)/audio/audio_pcm.o $(BUILD)/audio/audio_load.o \
	$(BUILD)/audio/audio_mix.o $(BUILD)/audio/audio_convert.o \
	$(BUILD)/audio/audio_ring.o $(BUILD)/audio/audio_json.o \
	$(BUILD)/audio/audio_none.o

BT_OBJECTS = $(BUILD)/bt/bt.o $(BUILD)/bt/mgmt.o $(BUILD)/bt/sock.o \
	$(BUILD)/bt/hidp.o $(BUILD)/bt/uhid.o

ICON_OBJECTS = $(BUILD)/icon/icon.o

ALL_LIBS = $(LIB) $(SONAME)
ifneq ($(strip $(filter wayland,$(FEATURES))),)
ALL_LIBS += $(WL_LIB) $(WL_SONAME)
endif
ifeq ($(POPUP_PC),yes)
ifneq ($(strip $(filter popup,$(FEATURES))),)
ALL_LIBS += $(POPUP_LIB) $(POPUP_SONAME)
endif
endif
ifneq ($(strip $(filter audio,$(FEATURES))),)
ALL_LIBS += $(AUDIO_LIB) $(AUDIO_SONAME)
endif
ifneq ($(strip $(filter bt,$(FEATURES))),)
ALL_LIBS += $(BT_LIB) $(BT_SONAME)
endif
ifneq ($(strip $(filter icon,$(FEATURES))),)
ALL_LIBS += $(ICON_LIB) $(ICON_SONAME)
endif

.PHONY: all layout clean check-exports check-needed size-report vendor-verify

all: $(ALL_LIBS)

$(BUILD):
	mkdir -p $(BUILD)

$(BUILD)/protocol:
	mkdir -p $(BUILD)/protocol

$(BUILD)/wayland:
	mkdir -p $(BUILD)/wayland

$(BUILD)/vendor/wayland:
	mkdir -p $(BUILD)/vendor/wayland

$(BUILD)/vendor/libffi: $(BUILD)/vendor
	mkdir -p $(BUILD)/vendor/libffi

$(BUILD)/vendor/libffi/x86: $(BUILD)/vendor/libffi
	mkdir -p $(BUILD)/vendor/libffi/x86

$(BUILD)/vendor:
	mkdir -p $(BUILD)/vendor

SHIM_OBJECTS = $(BUILD)/dominux_shim.o $(BUILD)/shim_socket.o $(BUILD)/shim_io.o $(BUILD)/shim_proc.o

$(BUILD)/dominux_shim.o: dominux_shim.c dominux_shim.h dominux_shim_internal.h dominux_export.h | $(BUILD)
	$(CC) $(CFLAGS) -I. -c -o $@ dominux_shim.c

$(BUILD)/shim_%.o: shim_%.c dominux_shim.h dominux_shim_internal.h dominux_export.h | $(BUILD)
	$(CC) $(CFLAGS) -I. -c -o $@ $<

$(PW_OBJECTS): $(BUILD)/%.o: %.c pw.h dominux_export.h | $(BUILD)
	$(CC) $(CFLAGS) $(PW_CFLAGS) -pthread -c -o $@ $<

$(LIB): $(SHIM_OBJECTS) $(PW_OBJECTS) $(CURDIR)/dominux_shim.map
	$(CC) $(LDFLAGS_COMMON) -Wl,-soname,$(SONAME) \
		-Wl,--version-script=$(CURDIR)/dominux_shim.map \
		-o $@ $(filter %.o,$^) $(PW_LINK)
	if [ -n "$(STRIP)" ]; then $(STRIP) --strip-unneeded $@; fi

$(SONAME): $(LIB)
	ln -sf $(LIB) $@

$(BUILD)/audio: | $(BUILD)
	mkdir -p $(BUILD)/audio

$(BUILD)/audio/%.o: audio/%.c audio/audio.h audio/audio_internal.h audio/audio_alsa.h dominux_export.h | $(BUILD)/audio
	$(CC) $(AUDIO_CFLAGS) -c -o $@ $<

$(AUDIO_LIB): $(AUDIO_OBJECTS) $(CURDIR)/audio/audio.map
	$(CC) $(LDFLAGS_COMMON) -Wl,-soname,$(AUDIO_SONAME) \
		-Wl,--version-script=$(CURDIR)/audio/audio.map \
		-o $@ $(filter %.o,$^) -pthread -ldl
	if [ -n "$(STRIP)" ]; then $(STRIP) --strip-unneeded $@; fi

$(AUDIO_SONAME): $(AUDIO_LIB)
	ln -sf $(AUDIO_LIB) $@

$(BUILD)/bt: | $(BUILD)
	mkdir -p $(BUILD)/bt

$(BUILD)/bt/%.o: bt/%.c bt/bt.h bt/bt_abi.h bt/bt_internal.h dominux_export.h | $(BUILD)/bt
	$(CC) $(BT_CFLAGS) -c -o $@ $<

$(BT_LIB): $(BT_OBJECTS) $(CURDIR)/bt/bt.map
	$(CC) $(LDFLAGS_COMMON) -Wl,-soname,$(BT_SONAME) \
		-Wl,--version-script=$(CURDIR)/bt/bt.map \
		-o $@ $(filter %.o,$^)
	if [ -n "$(STRIP)" ]; then $(STRIP) --strip-unneeded $@; fi

$(BT_SONAME): $(BT_LIB)
	ln -sf $(BT_LIB) $@

$(BUILD)/icon: | $(BUILD)
	mkdir -p $(BUILD)/icon

$(BUILD)/icon/%.o: icon/%.c icon/icon.h dominux_export.h | $(BUILD)/icon
	$(CC) $(ICON_CFLAGS) -c -o $@ $<

$(ICON_LIB): $(ICON_OBJECTS) $(CURDIR)/icon/icon.map
	$(CC) $(LDFLAGS_COMMON) -Wl,-soname,$(ICON_SONAME) \
		-Wl,--version-script=$(CURDIR)/icon/icon.map \
		-o $@ $(filter %.o,$^) -lm
	if [ -n "$(STRIP)" ]; then $(STRIP) --strip-unneeded $@; fi

$(ICON_SONAME): $(ICON_LIB)
	ln -sf $(ICON_LIB) $@

$(BUILD)/wayland/%.o: wayland/%.c $(wildcard wayland/internal*.h) wayland_event.h wayland.h \
	protocol/xdg-shell-server-protocol.h \
	protocol/fractional-scale-v1-server-protocol.h \
	protocol/linux-dmabuf-unstable-v1-server-protocol.h \
	protocol/viewporter-server-protocol.h \
	protocol/xdg-decoration-unstable-v1-server-protocol.h | $(BUILD)/wayland
	$(CC) $(WL_CFLAGS) -c -o $@ $<

$(BUILD)/vendor/wayland/%.o: vendor/wayland/src/%.c | $(BUILD)/vendor/wayland
	$(CC) $(WAYLAND_VENDOR_CFLAGS) -Ivendor/wayland/include -Ivendor/wayland/src \
		-Ivendor/wayland -Ivendor/libffi/include -c -o $@ $<

$(BUILD)/vendor/libffi/%.o: vendor/libffi/src/%.c | $(BUILD)/vendor/libffi/x86
	$(CC) $(WAYLAND_VENDOR_CFLAGS) -Ivendor/libffi/include -Ivendor/libffi/src \
		-Ivendor/libffi/src/x86 -c -o $@ $<

$(BUILD)/vendor/libffi/x86/%.o: vendor/libffi/src/x86/%.S | $(BUILD)/vendor/libffi/x86
	$(CC) $(WAYLAND_VENDOR_CFLAGS) -Ivendor/libffi/include -Ivendor/libffi/src/x86 \
		-c -o $@ $<

$(BUILD)/libwayland-server.a: $(WAYLAND_WL_OBJECTS)
	$(AR) $(ARFLAGS) $@ $(filter %.o,$^)

$(BUILD)/libffi.a: $(WAYLAND_FFI_OBJECTS)
	$(AR) $(ARFLAGS) $@ $(filter %.o,$^)


$(BUILD)/protocol/fractional-scale-v1-protocol.o: protocol/fractional-scale-v1-protocol.c | $(BUILD)/protocol
	$(CC) $(WL_CFLAGS) -c -o $@ $<

$(BUILD)/protocol/linux-dmabuf-unstable-v1-protocol.o: protocol/linux-dmabuf-unstable-v1-protocol.c | $(BUILD)/protocol
	$(CC) $(WL_CFLAGS) -c -o $@ $<

$(BUILD)/protocol/viewporter-protocol.o: protocol/viewporter-protocol.c | $(BUILD)/protocol
	$(CC) $(WL_CFLAGS) -c -o $@ $<

$(BUILD)/protocol/xdg-decoration-unstable-v1-protocol.o: protocol/xdg-decoration-unstable-v1-protocol.c | $(BUILD)/protocol
	$(CC) $(WL_CFLAGS) -c -o $@ $<

$(BUILD)/protocol/xdg-shell-protocol.o: protocol/xdg-shell-protocol.c | $(BUILD)/protocol
	$(CC) $(WL_CFLAGS) -c -o $@ $<

$(WL_LIB): $(WL_OBJECTS) $(BUILD)/libwayland-server.a $(BUILD)/libffi.a \
	$(CURDIR)/wayland.map
	$(CC) $(LDFLAGS_COMMON) -Wl,-soname,$(WL_SONAME) \
		-Wl,--version-script=$(CURDIR)/wayland.map \
		-o $@ $(WL_OBJECTS) $(BUILD)/libwayland-server.a $(BUILD)/libffi.a -lm -pthread
	if [ -n "$(STRIP)" ]; then $(STRIP) --strip-unneeded $@; fi

$(WL_SONAME): $(WL_LIB)
	ln -sf $(WL_LIB) $@

ifeq ($(POPUP_PC),yes)
$(BUILD)/popup.o: popup/popup.c popup/popup.h popup/popup_internal.h dominux_export.h | $(BUILD)
	$(CC) $(POPUP_CFLAGS) $(POPUP_PKG_CFLAGS) -I. -c -o $@ popup/popup.c

$(BUILD)/popup_%.o: popup/popup_%.c popup/popup.h popup/popup_internal.h dominux_export.h | $(BUILD)
	$(CC) $(POPUP_CFLAGS) $(POPUP_PKG_CFLAGS) -I. -c -o $@ $<

$(POPUP_LIB): $(POPUP_OBJECTS) $(CURDIR)/popup/popup.map
	$(CC) $(LDFLAGS_COMMON) -Wl,-soname,$(POPUP_SONAME) \
		-Wl,--version-script=$(CURDIR)/popup/popup.map \
		-o $@ $(filter %.o,$^) $(POPUP_PKG_LIBS) -lX11 -lXext -pthread
	if [ -n "$(STRIP)" ]; then $(STRIP) --strip-unneeded $@; fi

$(POPUP_SONAME): $(POPUP_LIB)
	ln -sf $(POPUP_LIB) $@
else
$(POPUP_LIB):
	@echo "popup: skipped (gtk+-3.0 webkit2gtk-4.1 not found)" >&2
	@false
endif

$(BUILD)/%.a: $(BUILD)/%.o
	$(AR) rcsD $@ $(filter %.o,$^)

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

check-exports check-needed: all
	sh $(CURDIR)/../scripts/audit-native.sh

size-report: all
	sh $(CURDIR)/../scripts/size-budget.sh

vendor-verify:
	sh $(CURDIR)/../scripts/vendor.sh --verify --offline

layout:
	$(CC) -O2 -Wall -Wextra -Werror $(LIBDRM_CFLAGS) -o layout.bin layout.c
	./layout.bin
	$(CC) -O2 -Wall -Wextra -Werror -I. -o bt_layout.bin bt/layout_bt.c
	./bt_layout.bin

clean:
	rm -rf $(BUILD)
	rm -f $(LIB) $(SONAME) $(WL_LIB) $(WL_SONAME) $(POPUP_LIB) $(POPUP_SONAME) \
		$(AUDIO_LIB) $(AUDIO_SONAME) $(BT_LIB) $(BT_SONAME) \
			$(ICON_LIB) $(ICON_SONAME) layout.bin bt_layout.bin
	rm -f *.o protocol/*.o
