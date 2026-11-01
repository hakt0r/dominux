# The launcher

A Quicksilver-shaped launcher for dominux: you type a fragment, the best object
comes back with its default verb already chosen, and `Tab` walks into the verb
and then into its argument. The look will be the tray's HTML kit in the WebKit
popup; everything below the pixels is plain JS with no display dependency.

```
  object pane          action pane         indirect pane
  > Terminator         > Open              > Files
    Terminal Emulator    Open With  ────────  Code
    terminator           New Window         > Terminal
```

## The sentence

| Stage | Pane | What Enter does |
| --- | --- | --- |
| 0 | object | runs the type's default verb (`open`, `run`, `ssh`) |
| 1 | action | runs it, or moves to the argument pane if the verb needs one |
| 2 | indirect object | runs the whole command |

`Tab` advances, `Shift+Tab` retreats, `Backspace` at an empty pane retreats,
`Escape` closes. The cursor is clamped to the rows that exist, and a stage
never advances without a selection.

A verb may be bound to one object (a `.desktop` file's own `Actions=`), which
is how "Open in New Window" exists for the terminal and for nothing else.

## Ranking

`match.js` scores text, `usage.js` remembers what you pick, and the blend is
where the "adaptive" part lives:

```
score_text   exact 1.0 · label prefix .95 · word start .9 · initials .85
             subsequence .8…(.6) · no match 0
usage(key)   ln(1 + count) · 0.5 ^ (age_days / 14)
blend        match · (0.55 + 0.45 · usage/(1+usage))
```

The empty query ranks purely by usage, so the launcher opens on your habits.
Picking a command bumps `object:<id>`, `action:<id>` and
`command:<object>|<action>|<indirect>` — the last one is what makes a full
sentence come back after two letters. Usage lives in
`$XDG_STATE_HOME/dominux/launcher-usage.json`, pruned at 90 days and 2000 keys.

## Sources

| Source | Objects | Notes |
| --- | --- | --- |
| `catalogs/desktop.js` | applications | XDG precedence, `Hidden`, `NoDisplay`, `OnlyShowIn` when a session is declared, desktop actions |
| `catalogs/path.js` | commands | `$PATH` + `~/.local/bin` + `~/bin`, first executable wins |
| `catalogs/hosts.js` | hosts | `~/.ssh/config` aliases (wildcards skipped), `HostName`/`User`/`Port` |

`Exec` is handled per the Desktop Entry spec: double-quote grouping with
`\"`, `` \` ``, `\$`, `\\` escapes, and the field codes `%f %F %u %U %i %c %k
%%` (an argument that cannot be filled — `%f` with no file — is dropped).
`Terminal=true` wraps the argv in the configured terminal with `-e`.

## Verbs

`actions.js` ships `open`, `open-with`, `run`, `run-in-terminal`, `ssh`,
`reveal`; `exec.js` turns each into an argv and spawns it detached. Unknown
verbs and unfillable arguments are `null`, and `launch` reports `false`
instead of throwing.

## Config

`~/.config/dominux/launcher.json` (see `--dump-config`):

```json
{
  "sources": { "desktop": true, "path": true, "hosts": true },
  "terminal": ["xterm"],
  "desktopEnv": null,
  "maxRows": 9
}
```

`desktopEnv` is the session name list used for `OnlyShowIn`; `null` means
"do not filter", because an entry that says `OnlyShowIn=GNOME` still runs here.

## Status

```sh
dominux launcher --print term      # the ranking the window will show
dominux launcher --json --no-hosts # the whole view model
dominux launcher --dump-config
```

The interactive window is **not wired yet**. The WebKit popup can load a
document and snapshot it, but it has no key path into the page and no
host→page update; both are needed before a keyboard UI can live there (see the
open items in `docs/TRAY-POPUP.md`). The transport is expected to be the
popup's JSON ring for keys and one `eval` call for the view model; the page
then only renders `panes[].rows` and the host keeps all the state.

Until then the session keeps using rofi for `$mod+d`.

## Tests

`jsrex test 'projects/dominux/tests/launcher-*.test.js'` — model, matching,
usage, the reducer, the `.desktop` parser, both catalogs, the verbs and the
wiring. Every scanner takes its `read`/`list`/`inspect` from the caller, so no
test touches a real `$HOME`, `$PATH` or `~/.ssh`.
