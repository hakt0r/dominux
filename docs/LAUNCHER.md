# The launcher

A Quicksilver-shaped launcher for dominux: you type a fragment, the best object
comes back with its default verb already chosen, and `Tab` walks into the verb
and then into its argument. The native surface and the WebKit popup share the
same dark panel palette, 4/8 px spacing grid, rounded panel, uniform icon box,
title/detail hierarchy, restrained selection and empty state; everything below
the pixels is plain JS with no display dependency.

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

## Super+d

The resident daemon owns the shortcut: at startup `surface.js` looks up every
keycode carrying keysym `d`, grabs `Mod4` with the Lock and NumLock combinations
(`Mod4`, `Mod4+Lock`, `Mod4+Mod2`, `Mod4+Lock+Mod2`) on the root window, and the
hidden loop blocks on the X socket itself (16 ms housekeeping timeout) so the
window maps without a polling timer. While
the launcher is open its active `GrabKeyboard` delivers the same combination to
the launcher window, where `key_event` maps it to a `toggle` event (a plain `d`
still types); the window hides without quitting the daemon. The override-redirect surface is
mapped and raised above ordinary windows, presses within 80 ms of the last
toggle are debounced, and adjacent X keyboard auto-repeat pairs for the Super+d
keycode are dropped.

The generated i3 `$mod+d` binding is still kept as the fallback for sessions
where the daemon is absent or its passive grab is refused: it checks the
daemon's heartbeat and writes the control file directly (no cold CLI start),
falling back to `dominux launcher toggle` when the heartbeat is stale.

## Rendering

The window is the launcher's own X11 surface (`surface.js`, `paint.js`): one
override-redirect window, `GrabKeyboard`, `GetKeyboardMapping` for the keysyms,
and a `PutImage` of a BGRA frame the view model is rasterised into with the
bundled Nerd Font. At 1x the panel is 760 px wide with a 12 px inset, 12 px
corner radius, 44/58/34 px header/sentence/footer bands and 46 px rows with
28 px icon boxes. Unknown glyphs fall back to the label monogram; long labels
and details ellipsize. A frame costs **~0.5 ms** at 1x and **~1.3 ms** at
2.53x for a full-height window, and the ranking **~0.6–1.5 ms** over 5,000
objects, so a keystroke lands well under 10 ms.

The WebKit page (`document.js`, `--webkit`) is the same view model rendered by
WebKitGTK. It is prettier and much slower: `webkit_web_view_get_snapshot` costs
**50–325 ms** per frame on this stack, which is why it is no longer the default.
See `docs/TRAY-POPUP.md` for that host.

## Status

```sh
dominux launcher                  # the window
… --print term                    # the ranking the window shows
… --json --no-hosts               # the whole view model
… --html --print term             # the WebKit page instead of the native one
… --webkit                        # draw with WebKit
… --dump-config
dominux session                   # $mod+d toggles the resident launcher
```

The launcher is the session's default `$mod+d` command when the tree is run
from source or from an install; rofi remains the fallback when the component
resolve picks it instead.

## Tests

`jsrex test 'projects/dominux/tests/launcher-*.test.js'` — model, matching,
usage, the reducer, the `.desktop` parser, both catalogs, the verbs, the
keymap, the renderer, the WebKit page and both run loops. Every scanner takes
its `read`/`list`/`inspect` from the caller, so no test touches a real `$HOME`,
`$PATH` or `~/.ssh`.
