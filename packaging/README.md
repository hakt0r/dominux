# packaging

`packaging/dominux` is the `bin/dominux` wrapper shipped in every release. It
is POSIX `sh`, resolves symlinks (so a link in `~/.local/bin` works), derives
the release prefix from its own location, exports `DOMINUX_ROOT` and
`LD_LIBRARY_PATH`, then execs:

```sh
"$prefix/bin/jsrex" run "$prefix/share/dominux/tools/dominux.js" -- "$@"
```

The runtime is the only dependency; the wrapper contains no install logic.
`scripts/build-release.sh` installs it with mode `0755` and records its hash in
`share/dominux/manifest.json`.
