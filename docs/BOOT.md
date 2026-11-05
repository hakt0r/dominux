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
launcher and the wallpaper. The first venus context occasionally wedges; the
script retries the boot once or twice for that reason.

`--gpu venus-client` gives the chroot clients a venus device, whose dma-bufs
the server cannot sample across devices. Two test-only shadows replace only the
frame transport inside the desktop image: `src/bar/present.js` and
`src/x11p/frames.js` send the same CPU frames with PutImage. The renderers,
models and painters are untouched.
