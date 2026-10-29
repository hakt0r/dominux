#define _GNU_SOURCE

#include <drm/drm.h>
#include <drm/drm_mode.h>
#include <linux/input.h>
#include <stddef.h>
#include <stdio.h>
#include <sys/poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>

#define SIZE(tag) \
    printf("sizeof(%s) = %zu\n", #tag, sizeof(struct tag))

#define FIELD(tag, field) \
    printf("offsetof(%s, %s) = %zu\n", #tag, #field, offsetof(struct tag, field))

#define SIZE_AS(label, tag) \
    printf("sizeof(%s) = %zu\n", label, sizeof(struct tag))

#define FIELD_AS(label, tag, field) \
    printf("offsetof(%s, %s) = %zu\n", label, #field, offsetof(struct tag, field))

int main(void)
{
    SIZE(pollfd);
    FIELD(pollfd, fd);
    FIELD(pollfd, events);
    FIELD(pollfd, revents);

    SIZE(drm_mode_card_res);
    FIELD(drm_mode_card_res, fb_id_ptr);
    FIELD(drm_mode_card_res, crtc_id_ptr);
    FIELD(drm_mode_card_res, connector_id_ptr);
    FIELD(drm_mode_card_res, encoder_id_ptr);
    FIELD(drm_mode_card_res, count_fbs);
    FIELD(drm_mode_card_res, count_crtcs);
    FIELD(drm_mode_card_res, count_connectors);
    FIELD(drm_mode_card_res, count_encoders);
    FIELD(drm_mode_card_res, min_width);
    FIELD(drm_mode_card_res, max_width);
    FIELD(drm_mode_card_res, min_height);
    FIELD(drm_mode_card_res, max_height);

    SIZE(drm_mode_get_connector);
    FIELD(drm_mode_get_connector, encoders_ptr);
    FIELD(drm_mode_get_connector, modes_ptr);
    FIELD(drm_mode_get_connector, props_ptr);
    FIELD(drm_mode_get_connector, prop_values_ptr);
    FIELD(drm_mode_get_connector, count_modes);
    FIELD(drm_mode_get_connector, count_props);
    FIELD(drm_mode_get_connector, count_encoders);
    FIELD(drm_mode_get_connector, encoder_id);
    FIELD(drm_mode_get_connector, connector_id);
    FIELD(drm_mode_get_connector, connector_type);
    FIELD(drm_mode_get_connector, connector_type_id);
    FIELD(drm_mode_get_connector, connection);
    FIELD(drm_mode_get_connector, mm_width);
    FIELD(drm_mode_get_connector, mm_height);
    FIELD(drm_mode_get_connector, subpixel);

    SIZE(drm_mode_get_encoder);
    FIELD(drm_mode_get_encoder, encoder_id);
    FIELD(drm_mode_get_encoder, encoder_type);
    FIELD(drm_mode_get_encoder, crtc_id);
    FIELD(drm_mode_get_encoder, possible_crtcs);
    FIELD(drm_mode_get_encoder, possible_clones);

    /* DRM_IOCTL_MODE_GETCRTC uses struct drm_mode_crtc; there is no
       drm_mode_get_crtc in the installed UAPI headers. */
    SIZE_AS("drm_mode_get_crtc", drm_mode_crtc);
    FIELD_AS("drm_mode_get_crtc", drm_mode_crtc, set_connectors_ptr);
    FIELD_AS("drm_mode_get_crtc", drm_mode_crtc, count_connectors);
    FIELD_AS("drm_mode_get_crtc", drm_mode_crtc, crtc_id);
    FIELD_AS("drm_mode_get_crtc", drm_mode_crtc, fb_id);
    FIELD_AS("drm_mode_get_crtc", drm_mode_crtc, x);
    FIELD_AS("drm_mode_get_crtc", drm_mode_crtc, y);
    FIELD_AS("drm_mode_get_crtc", drm_mode_crtc, gamma_size);
    FIELD_AS("drm_mode_get_crtc", drm_mode_crtc, mode_valid);
    FIELD_AS("drm_mode_get_crtc", drm_mode_crtc, mode);

    SIZE(drm_mode_create_dumb);
    FIELD(drm_mode_create_dumb, height);
    FIELD(drm_mode_create_dumb, width);
    FIELD(drm_mode_create_dumb, bpp);
    FIELD(drm_mode_create_dumb, flags);
    FIELD(drm_mode_create_dumb, handle);
    FIELD(drm_mode_create_dumb, pitch);
    FIELD(drm_mode_create_dumb, size);

    SIZE(drm_mode_map_dumb);
    FIELD(drm_mode_map_dumb, handle);
    FIELD(drm_mode_map_dumb, pad);
    FIELD(drm_mode_map_dumb, offset);

    SIZE(drm_mode_fb_cmd2);
    FIELD(drm_mode_fb_cmd2, fb_id);
    FIELD(drm_mode_fb_cmd2, width);
    FIELD(drm_mode_fb_cmd2, height);
    FIELD(drm_mode_fb_cmd2, pixel_format);
    FIELD(drm_mode_fb_cmd2, flags);
    FIELD(drm_mode_fb_cmd2, handles);
    FIELD(drm_mode_fb_cmd2, pitches);
    FIELD(drm_mode_fb_cmd2, offsets);
    FIELD(drm_mode_fb_cmd2, modifier);

    SIZE(drm_mode_atomic);
    FIELD(drm_mode_atomic, flags);
    FIELD(drm_mode_atomic, count_objs);
    FIELD(drm_mode_atomic, objs_ptr);
    FIELD(drm_mode_atomic, count_props_ptr);
    FIELD(drm_mode_atomic, props_ptr);
    FIELD(drm_mode_atomic, prop_values_ptr);
    FIELD(drm_mode_atomic, reserved);
    FIELD(drm_mode_atomic, user_data);

    SIZE(drm_mode_get_plane);
    FIELD(drm_mode_get_plane, plane_id);
    FIELD(drm_mode_get_plane, crtc_id);
    FIELD(drm_mode_get_plane, fb_id);
    FIELD(drm_mode_get_plane, possible_crtcs);
    FIELD(drm_mode_get_plane, gamma_size);
    FIELD(drm_mode_get_plane, count_format_types);
    FIELD(drm_mode_get_plane, format_type_ptr);

    SIZE(drm_mode_get_plane_res);
    FIELD(drm_mode_get_plane_res, plane_id_ptr);
    FIELD(drm_mode_get_plane_res, count_planes);

    SIZE(drm_mode_get_property);
    FIELD(drm_mode_get_property, values_ptr);
    FIELD(drm_mode_get_property, enum_blob_ptr);
    FIELD(drm_mode_get_property, prop_id);
    FIELD(drm_mode_get_property, flags);
    FIELD(drm_mode_get_property, name);
    FIELD(drm_mode_get_property, count_values);
    FIELD(drm_mode_get_property, count_enum_blobs);

    SIZE(drm_mode_obj_get_properties);
    FIELD(drm_mode_obj_get_properties, props_ptr);
    FIELD(drm_mode_obj_get_properties, prop_values_ptr);
    FIELD(drm_mode_obj_get_properties, count_props);
    FIELD(drm_mode_obj_get_properties, obj_id);
    FIELD(drm_mode_obj_get_properties, obj_type);

    SIZE(drm_event);
    FIELD(drm_event, type);
    FIELD(drm_event, length);

    SIZE(input_event);
    FIELD(input_event, time);
    FIELD(input_event, type);
    FIELD(input_event, code);
    FIELD(input_event, value);

    SIZE(stat);
    FIELD(stat, st_dev);
    FIELD(stat, st_ino);
    FIELD(stat, st_mode);
    FIELD(stat, st_nlink);
    FIELD(stat, st_uid);
    FIELD(stat, st_gid);
    FIELD(stat, st_rdev);
    FIELD(stat, st_size);
    FIELD(stat, st_blksize);
    FIELD(stat, st_blocks);
    FIELD(stat, st_atim);
    FIELD(stat, st_mtim);
    FIELD(stat, st_ctim);

    SIZE(sockaddr_un);
    FIELD(sockaddr_un, sun_family);
    FIELD(sockaddr_un, sun_path);

    return 0;
}
