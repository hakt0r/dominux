# Boot: stage 1 and stage 2

dominux boots in two stages so the desktop can grow without rebuilding the
boot path.

## Stage 1 — the initramfs

`dist/initramfs-*.cpio.gz` holds the kernel's early userland and nothing that a
session needs:

- busybox, `rootfs/init`, the jsrex runtime, `src/`, the native shim and the
  libraries resolved by `ldd`;
- the X server, the boot splash and the graphical greeter;
- Linux-PAM and `/etc/pam.d/dominux` for the greeter.

It starts the server, paints the splash, runs the greeter and then mounts
stage 2 at `/sysroot` and chroots into it for the session. It never owns the
desktop packages.

Built by `scripts/make-initramfs.sh` (no `--rootfs`).

## Boot splash on a regular host

The downloaded release does not need the initramfs image to show the splash:
`dominux-dm.service` starts the dominux X server on tty1 before the graphical
greeter, and the server paints the splash with `splash: true` (the default).
`dominux install --manager --bootsplash` (as root, with the same `--prefix`)
enables that path on a systemd + GRUB host: it installs the display manager,
writes `/etc/dominux.json` with `"splash": true`, clears `-nosplash` from the
DM state (`/var/lib/dominux/dm.json`) and adds
`/etc/default/grub.d/90-dominux-bootsplash.cfg` with `quiet
vt.global_cursor_default=0` (then `update-grub`). An existing plymouth install
is detected and left alone unless `--force` is passed. Remove the quieting with
`rm /etc/default/grub.d/90-dominux-bootsplash.cfg && update-grub` and restore
`splash` in `/etc/dominux.json` if desired.

## Stage 2 — the desktop disk

`dist/dominux.img` is a raw ext4 image. It carries the userland:

- i3, xterm, terminator, dbus, feh/xwallpaper, WebKitGTK, PAM and the X11
  libraries (`contrib/apps/Containerfile`);
- jsrex, `src/`, `tools/`, `contrib/`, the shim and the session pieces that
  `scripts/session-stage.sh --desktop` installs.

Built by:

```sh
sh scripts/apps-rootfs.sh --build
sh scripts/session-stage.sh build/initramfs --desktop build/apps-rootfs \
    --jsrex target/release/jsrex
sh scripts/build-image.sh --rootfs build/apps-rootfs --out dist/dominux.img
```

The kernel needs `CONFIG_VIRTIO_BLK`, `CONFIG_EXT4_FS` and their dependencies
(`kernel/dominux.config`); `run-qemu.sh --disk dist/dominux.img` attaches it as
`/dev/vda`.

Packages are added by editing `contrib/apps/Containerfile` and rebuilding the
image. Nothing in stage 1 changes.

## The rig

`scripts/sessioncheck.sh` builds both stages, boots them headful with
QEMU/KVM, and asserts the splash, the greeter JSON, the bar, the strut, the
launcher and the wallpaper. A failed boot is reported, not retried: the bar
requests a Vulkan-only wgpu instance, because wgpu's GL/EGL backend opened the
DRM card node and wedged the first venus device.

`--gpu venus-client` gives the chroot clients a venus device, whose dma-bufs
the server cannot sample across devices. The staged session exports
`DOMINUX_PRESENT=putimage` (in `scripts/session-session.sh`), so the bar,
launcher and tray popup present their frames from the CPU with PutImage while
their renderers stay on the GPU. The renderers, models and painters are
untouched.
