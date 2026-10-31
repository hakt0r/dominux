# packaging

`scripts/build-release.sh` builds two standalone executables with
`jsrex compile` and installs them into the release:

| Artifact | Entry | Embeds |
| --- | --- | --- |
| `bin/dominux` | `scripts/standalone.js` | `tools/`, `scripts/`, `systemd/`, `src/version.js`, `contrib/theme`, `contrib/wallpaper` |
| `bin/dominux-server` | `src/main.js` | `src/` |

Neither needs `jsrex run` or the JS tree at runtime. When the binary sits next
to `share/dominux` (a release tree or an installed version) it uses that tree
for `contrib` assets, the manifest and the systemd units; otherwise it reads
them from the embedded copy.

`bin/jsrex` is still shipped for the initramfs rig (`--rig`), but the desktop
path is the compiled binaries.
