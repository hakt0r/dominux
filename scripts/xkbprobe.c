#include <xcb/xcb.h>
#include <xkbcommon/xkbcommon.h>
#include <xkbcommon/xkbcommon-x11.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int fail = 0;
static void check(int ok, const char *what) {
    printf("%s: %s\n", ok ? "PASS" : "FAIL", what);
    if (!ok) fail = 1;
}

int main(int argc, char **argv) {
    const char *display = argc > 1 ? argv[1] : ":55";
    xcb_connection_t *conn = xcb_connect(display, NULL);
    if (xcb_connection_has_error(conn)) { fprintf(stderr, "cannot connect to %s\n", display); return 2; }
    uint16_t major = 0, minor = 0;
    uint8_t base_event = 0, base_error = 0;
    if (!xkb_x11_setup_xkb_extension(conn, 1, 0, XKB_X11_SETUP_XKB_EXTENSION_NO_FLAGS,
                                     &major, &minor, &base_event, &base_error)) {
        fprintf(stderr, "xkb_x11_setup_xkb_extension failed\n");
        return 2;
    }
    int32_t device = xkb_x11_get_core_keyboard_device_id(conn);
    check(device >= 0, "core keyboard device id");
    struct xkb_context *ctx = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
    if (!ctx) { fprintf(stderr, "no context\n"); return 2; }
    struct xkb_keymap *keymap = xkb_x11_keymap_new_from_device(ctx, conn, device, XKB_KEYMAP_COMPILE_NO_FLAGS);
    check(keymap != NULL, "xkb_x11_keymap_new_from_device compiles the server keymap");
    if (!keymap) return 1;
    struct xkb_state *state = xkb_state_new(keymap);
    check(state != NULL, "state created");
    xkb_layout_index_t layouts = xkb_keymap_num_layouts(keymap);
    const char *layout_name = xkb_keymap_layout_get_name(keymap, 0);
    printf("info: layouts=%u layout0=%s\n", (unsigned)layouts, layout_name ? layout_name : "(null)");
    if (argc > 2) check(layouts == (xkb_layout_index_t)atoi(argv[2]), "expected layout count");

    xkb_keycode_t key_umlaut_a = 0, key_umlaut_o = 0, key_umlaut_u = 0, key_ssharp = 0;
    xkb_keycode_t key_euro = 0, key_dead_acute = 0, key_altgr = 0, key_a = 0, key_caps = 0, key_shift = 0;
    int key108_level3 = 0;
    for (xkb_keycode_t k = 8; k <= 255; k++) {
        for (xkb_layout_index_t g = 0; g < xkb_keymap_num_layouts_for_key(keymap, k); g++) {
            xkb_level_index_t n = xkb_keymap_num_levels_for_key(keymap, k, g);
            for (xkb_level_index_t l = 0; l < n; l++) {
                const xkb_keysym_t *syms = NULL;
                int count = xkb_keymap_key_get_syms_by_level(keymap, k, g, l, &syms);
                if (count <= 0 || !syms) continue;
                for (int i = 0; i < count; i++) {
                    xkb_keysym_t s = syms[i];
                    if (s == 0x00e4 && !key_umlaut_a) key_umlaut_a = k;
                    if (s == 0x00f6 && !key_umlaut_o) key_umlaut_o = k;
                    if (s == 0x00fc && !key_umlaut_u) key_umlaut_u = k;
                    if (s == 0x00df && !key_ssharp) key_ssharp = k;
                    if (s == 0x20ac && !key_euro) key_euro = k;
                    if (s == 0xfe51 && !key_dead_acute) key_dead_acute = k;
                    if (s == 0xfe03 && !key_altgr) key_altgr = k;
                    if (s == 0xfe03 && k == 108) key108_level3 = 1;
                    if (s == 0x0061 && !key_a && l == 0) key_a = k;
                    if (s == 0xffe5 && !key_caps) key_caps = k;
                    if (s == 0xffe1 && !key_shift) key_shift = k;
                }
            }
        }
    }
    printf("info: keys a=%u umlaut_a=%u umlaut_o=%u umlaut_u=%u ssharp=%u euro=%u dead_acute=%u altgr=%u caps=%u shift=%u\n",
           key_a, key_umlaut_a, key_umlaut_o, key_umlaut_u, key_ssharp, key_euro, key_dead_acute, key_altgr, key_caps, key_shift);
    check(key_a != 0, "key a found");
    check(key_umlaut_a != 0 && key_umlaut_o != 0 && key_umlaut_u != 0 && key_ssharp != 0, "ä ö ü ß present");
    check(key_euro != 0, "€ present");
    check(key_dead_acute != 0, "dead_acute present");
    check(key_altgr != 0, "ISO_Level3_Shift key present");
    check(key108_level3 != 0, "keycode 108 carries ISO_Level3_Shift in the layout");
    check(xkb_state_key_get_one_sym(state, key_umlaut_a) == 0x00e4, "base ä");
    check(xkb_state_key_get_one_sym(state, key_ssharp) == 0x00df, "base ß");
    check(xkb_state_key_get_one_sym(state, key_dead_acute) == 0xfe51, "dead_acute keysym");
    xkb_state_update_key(state, key_altgr, XKB_KEY_DOWN);
    check(xkb_state_key_get_one_sym(state, key_euro) == 0x20ac, "AltGr level produces €");
    xkb_state_update_key(state, key_altgr, XKB_KEY_UP);
    check(xkb_state_key_get_one_sym(state, key_euro) != 0x20ac, "AltGr release restores base");
    xkb_state_update_key(state, key_shift, XKB_KEY_DOWN);
    check(xkb_state_key_get_one_sym(state, key_a) == 0x0041, "Shift produces A");
    xkb_state_update_key(state, key_shift, XKB_KEY_UP);
    xkb_state_update_key(state, key_caps, XKB_KEY_DOWN);
    xkb_state_update_key(state, key_caps, XKB_KEY_UP);
    check(xkb_state_key_get_one_sym(state, key_a) == 0x0041, "Caps Lock produces A");
    xkb_state_update_key(state, key_caps, XKB_KEY_DOWN);
    xkb_state_update_key(state, key_caps, XKB_KEY_UP);
    check(xkb_state_key_get_one_sym(state, key_a) == 0x0061, "second Caps Lock restores a");
    xkb_state_unref(state);
    xkb_keymap_unref(keymap);
    xkb_context_unref(ctx);
    xcb_disconnect(conn);
    return fail;
}
