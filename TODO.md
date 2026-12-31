# dominux TODO

Open work only. Delete this file when the list is empty.

- **Keyring auto-unlock + Chrome first-site stall**: the session bus env now reaches
  `i3`/bar/launcher and the greeter/keyring plumbing is unit-tested. Still needs a fresh
  DM/greeter login with the user's password on `blu` to confirm the keyring unlocks and
  Chrome's first site load no longer stalls >10 s. Never use `--password-store=basic`.
- **Wi-Fi PSK persistence**: `GlitterForce` is still `psk-flags=1` (agent-owned) with no
  retrievable secret (`nmcli -s` returns empty). The connection now survives session logout
  because `ensure_network` clears `connection.permissions` on the active link, but a cold
  NetworkManager restart still needs the PSK stored (`psk-flags=0`) or supplied once.
- **Present scheduling on `blu`**: metrics now separate queue/fence/paint/compose/complete
  and late cause. Ghostty still shows server-side late/slipped (~30/79) alongside fence
  wait; tune or investigate the remaining server misses.
- **Memory/perf follow-up on `blu`**: re-measure per-process PSS after V8 trim/mimalloc
  hooks; check YouTube/Chrome fluidity, BT menu, `systemctl --user`, NM widget; rustify or
  C-ify hot JS paths if needed.
- **Release `0.12.9`**: bump `src/version.js` (`0.12.8`), clean temp files, run gates,
  build/publish artifact, update site and version caption.
