CC ?= cc
CFLAGS ?= -O2 -fPIC -shared -Wall -Wextra -Werror

LIB = libdominux.so
SONAME = libdominux.so.1

LIBDRM_CFLAGS := $(shell pkg-config --cflags libdrm 2>/dev/null)
ifeq ($(strip $(LIBDRM_CFLAGS)),)
LIBDRM_CFLAGS := -I/usr/include/libdrm
endif

.PHONY: all layout clean

all: $(LIB) $(SONAME)

$(LIB): dominux_shim.c dominux_shim.h
	$(CC) $(CFLAGS) -o $@ dominux_shim.c

$(SONAME): $(LIB)
	ln -sf $(LIB) $@

layout:
	$(CC) -O2 -Wall -Wextra -Werror $(LIBDRM_CFLAGS) -o layout.bin layout.c
	./layout.bin

clean:
	rm -f $(LIB) $(SONAME) layout.bin
