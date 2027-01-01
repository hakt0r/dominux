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
| 0 | object | runs the type's default verb (`open`, `run`, `ssh`, `invoke`) |
| 1 | action | runs it, or moves to the argument pane if the verb needs one |
| 2 | indirect object | runs the whole command |

`Tab` advances, `Shift+Tab` retreats, `Backspace` at an empty pane retreats,
`Escape` closes. The cursor is clamped to the rows that exist, and a stage
never advances without a selection.

The argument pane is dynamic: it is open only when the selected action (or, in
stage 0, the previewed default action) declares an `indirect` argument. An
action that takes none renders a two-column sentence; `Open With`, `SSH`,
`Copy`, `Move` and the other argument-taking verbs open the third column as the
selection changes. Actions whose `indirect` accepts `text` (including `SSH` and
the `*` wildcard) also offer the typed query itself as a free-text argument row,
so a command can be typed rather than only picked from the catalog. An action
may combine fields with an indirect argument: the form is submitted into the
argument stage and both the field values and the argument reach `perform`.

A verb may be bound to one object (a `.desktop` file's own `Actions=`), which
is how "Open in New Window" exists for the terminal and for nothing else.

## Ranking

`match.js` scores text, `usage.js` remembers what you pick, and the blend is
where the "adaptive" part lives:

```
score_text   exact 1.0 · label prefix .95 · word start .9 · initials .85
             subsequence .8…(.6) · no match 0
usage(key)   ln(1 + count) · 0.5 ^ (age_days / 14)
blend        match · (0.8 + 0.2 · usage/(1+usage))
```

The match keeps **0.8** of the blended score and learned usage only **0.2**.
Label matches dominate: keywords are weighted 0.95 and the detail/path only
0.8, and the detail/path is consulted only when the label is below a prefix
match. That ordering means a heavily used file whose path happens to contain
`Documents` cannot outrank the `Documents` folder's label prefix — typing
`Documents` opens the folder — while usage still breaks ties between equal
matches and adapts which prefix wins. The empty query ranks purely by usage, so
the launcher opens on your habits.
Picking a command bumps `object:<id>`, `action:<id>` and
`command:<object>|<action>|<indirect>` — the last one is what makes a full
sentence come back after two letters. Usage lives in
`$XDG_STATE_HOME/dominux/launcher-usage.json`, pruned at 90 days and 2000 keys.
`maxRows` caps the rows a command exposes.

## The catalog cache

Opening the window never waits for a scan. `store.js` is a small reactive store
built on `rt:signals`:

- `start()` reads the cache snapshot and publishes it in one `batch()`; a
  missing or stale cache becomes an **immediate** empty/stale catalog while the
  rebuild runs in the background.
- `rebuild()` is single-flight. A second request joins the running scan; a
  `force` request schedules exactly one follow-up scan after the current one.
  Scans carry a config generation, so a scan that outlives a config change is
  discarded instead of overwriting the newer result.
- Every finished scan writes the cache once and publishes the new catalog and
  status in one `batch()`, so one scan is exactly one effect flush. The
  resident loop subscribes to the store and adopts the rebuilt command without
  touching the UI thread, while hidden it stays asleep until the wake.
- The cache shape includes the sources, `files` knobs, `mediaDirs`, and a
  plugin fingerprint (plugin id, path, mtime/size). Changing any of them makes
  the old cache a miss rather than silently stale.
- `launcher.json` is watched with `fileSignal` (decoded as UTF-8); a change is
  parsed, normalised and folded into the store once per tick. A timer
  (`timeSignal`) revalidates a fresh cache when its 15 minute TTL expires.
  Callbacks are skipped when a write matches the current config, so saving from
  the dialog does not echo. If the watch cannot be armed the launcher logs it
  and **Reload Configuration** remains the fallback.
- A background refresh adopts the new catalog into the existing command rather
  than replacing it, so the typed query, open scope, form and settings dialog
  (including in-progress edits) survive a rescan.

`store.js` also keeps the reactive primitives testable with injected
`read`/`write`/`make`/`load`/`timer`, so tests never touch a real `$HOME` or
run a real timer.

## Sources

| Source | Objects | Notes |
| --- | --- | --- |
| `catalogs/desktop.js` | applications | XDG precedence, `Hidden`, `NoDisplay`, `OnlyShowIn` when a session is declared, desktop actions |
| `catalogs/path.js` | commands | `$PATH` + `~/.local/bin` + `~/bin`, first executable wins |
| `catalogs/hosts.js` | hosts | `~/.ssh/config` aliases (wildcards skipped), `HostName`/`User`/`Port` |
| `catalogs/files.js` | files and folders | user dirs or `mediaDirs`, `depth`/`limit` bound the walk |
| `catalogs/media.js` | media | typed subset of the same walk (video, audio, image) |
| `catalogs/collections.js` | collections | `~/.config/dominux/collections.json` saved searches/paths |
| `system.js` | launcher commands | built-in control objects, see below |
| plugin sources | whatever a plugin returns | `plugin:<id>:<source>`, enabled per source |

`Exec` is handled per the Desktop Entry spec: double-quote grouping with
`\"`, `` \` ``, `\$`, `\\` escapes, and the field codes `%f %F %u %U %i %c %k
%%` (an argument that cannot be filled — `%f` with no file — is dropped).
`Terminal=true` wraps the argv in the configured terminal with `-e`.

## Launcher commands

`system.js` contributes typed `action` objects, each with a default `Invoke`
verb:

| Object | Command | What happens |
| --- | --- | --- |
| Launcher Settings | `settings` | opens the configuration dialog in place |
| Rebuild Catalog | `reindex` | forces a background scan, closes the window, stays resident |
| Reload Configuration | `reload` | re-reads `launcher.json` and re-imports plugins |
| Reset Learned Ranking | `usage-reset` | clears the usage table and republishes the ranking |
| Quit Launcher | `quit` | stops the resident daemon |

The objects are searchable by id, label, detail and keywords (for example
`refresh`, `frecency`, `preferences`).

## The settings dialog

`Launcher Settings` (or `dominux launcher --settings`, or the control verb
`settings`) opens a modal dialog rendered by the same painter and page
renderer as the sentence.

- `↑↓` / `Tab` / `Shift+Tab` move, `Enter` flips a toggle or activates a row,
  `Space` flips a toggle, typing edits text and number rows, `Backspace`
  deletes, `Escape` cancels.
- The rows cover every source toggle (including plugin sources), the row
  limit, the terminal argv, desktop names, file depth/limit, media folders,
  plugin folders, one enable/disable toggle per plugin, and Save/Cancel. Only
  plugin sources that are currently loaded are listed: disabling or removing a
  plugin prunes its `plugin:<id>:<source>` key from the normalised config and
  its toggle disappears from the dialog.
- `Save changes` returns a `settings` effect. The session writes
  `launcher.json` (merging into the existing file so unknown keys such as
  `usagePath` survive), updates the reactive store, reloads plugins when their
  config changed, and rebuilds the catalog in the background when the shape
  changed.

## Verbs

`actions.js` ships `open`, `open-with`, `run`, `run-in-terminal`, `ssh`,
`reveal`, `play`, `view`, `edit`, `copy`, `move`, `rename`, `duplicate`,
`trash`, `compress`, `collection-run`, `invoke` and the text verbs `encode-url`,
`uppercase-text`, `lowercase-text` and `append-text`; `exec.js` turns each into
an argv and spawns it detached. Unknown verbs and unfillable arguments are
`null`, and `launch` reports `false` instead of throwing. Text verbs act on a
first-class `text` object (whose default verb is `encode-url`). File verbs
that transform a path — `copy`, `move`, `rename`, `duplicate`, `compress` — and
the text verbs resolve to a typed result object with `source: 'transform'`
instead of `true`, so they can be chained.

## Chaining

An action result chains back into pane 1 so another action can be applied. The
native surface and the WebKit popup focus any returned object — a file verb
result, a text transform result, or an object/array returned by a plugin or
config `run` — in the object pane, keep the window open and clear the query.
Chaining works in one-shot mode too: the window re-shows instead of closing.
Because the result is an ordinary typed object, a pipeline is data:
`encode-url` then `uppercase-text`, or `duplicate` then `rename` on the copy.

## Config

`~/.config/dominux/launcher.json` (see `--dump-config`):

```json
{
  "sources": { "desktop": true, "path": true, "hosts": true, "files": true, "media": true, "collections": true, "system": true },
  "terminal": ["xterm"],
  "desktopEnv": null,
  "maxRows": 9,
  "files": { "depth": 4, "limit": 4000 },
  "mediaDirs": null,
  "plugins": { "dirs": [], "disabled": [] },
  "actions": []
}
```

`desktopEnv` is the session name list used for `OnlyShowIn`; `null` means
"do not filter", because an entry that says `OnlyShowIn=GNOME` still runs here.
`plugins.dirs` adds extra plugin folders (the default is
`$XDG_CONFIG_HOME/dominux/plugins`, and `~/` expands); `plugins.disabled` turns
a plugin off by id. Disabling a plugin also prunes its
`plugin:<id>:<source>` keys from the normalised `sources` map. A `--no-desktop`
style flag overrides the file for that run without rewriting it.

### Custom actions

`actions` turns a shell one-liner into a typed verb without a plugin:

```json
{
  "actions": [
    {
      "id": "github",
      "label": "Open in GitHub",
      "types": ["file", "folder"],
      "command": ["xdg-open", "https://github.com/acme/repo/blob/main/{path}"]
    },
    {
      "id": "tag",
      "label": "Append Note",
      "types": ["file"],
      "indirect": "folder",
      "fields": [{ "name": "text", "label": "Note" }],
      "command": ["sh", "-c", "printf %s \"$1\" >> \"$2/notes\"", "sh", "{field:text}", "{arg_path}"]
    }
  ]
}
```

`command` is an argv array (a string is whitespace-split) and expands
`{path}`, `{label}`, `{detail}`, `{type}`, `{arg}` (indirect path or label),
`{arg_path}`, `{arg_label}`, `{query}` and `{field:<name>}`. `exec` uses the
Desktop Entry field codes instead (`%f` resolves to the indirect file or, for
file-like objects, the object itself). An `indirect` of `'text'` (or `'*'`)
accepts free-typed arguments, so a custom action can take arbitrary input. The
action id is prefixed `config:`, so it cannot collide with a built-in verb.

## Plugins

A plugin is a JS module in a plugin folder. It exports a descriptor through
named exports (or a single `plugin` object) with no imports required:

```js
// ~/.config/dominux/plugins/notes.js
export const id = 'notes'
export const label = 'Notes'

export const sources = [
  {
    id: 'journal',
    label: 'Journal',
    scan: async () => [
      { id: 'note:today', type: 'file', label: 'Today', detail: 'Journal', payload: { path: '/home/u/notes/today.md' } },
    ],
  },
]

export const actions = [
  {
    id: 'pin',
    label: 'Pin Note',
    types: ['file'],
    command: ['touch', '{path}.pinned'],
  },
  {
    id: 'duplicate-note',
    label: 'Duplicate Note',
    types: ['file'],
    run: async (command) => ({ id: `note:${command.object.id}`, type: 'file', label: 'Copy' }),
  },
]
```

- `id` defaults to the file name when omitted. Sources get the global id
  `plugin:<plugin>:<source>`; actions get `plugin:<plugin>:<action>`.
- `scan(context)` receives the current config and returns object specs
  (normalised through `create_object`).
- Actions use the same fields as built-in verbs (`types`, `indirect`,
  `fields`, `when`, `exec`, `command`) and may add `run(command, options)`.
  `indirect: 'text'` or `'*'` accepts free-typed arguments. A `run` that
  resolves to an object (or `{ object }` / array of them) chains the result
  back into pane 1 on the native surface; a `run` returning an undefined/null/
  boolean value does not chain. A thrown error becomes an `Error` value, never a
  crash.
- Source and action failures are isolated: a broken module is reported once as
  `dominux launcher: plugin <path>: <message>` and skipped.
- Plugin folders load modules in sorted path order, ignore dotfiles and
  non-JS files, dedupe by plugin id, and pass a cache-busting query on reload.
  The cache fingerprint includes the plugin file stamp, so changing a plugin
  invalidates the cached catalog.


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
and details ellipsize. The resident window height is reserved once for the
configured `maxRows` (clamped to the metrics' minimum/maximum) rather than the
current row count, and is only refitted when the display scale changes — typing
never resizes the window. When a pane holds more rows than fit, the painter
scrolls the list so the selected row stays visible. Only panes whose `open`
flag is true are laid out, so the sentence renders two columns for an
action without an argument and three when it takes one; the WebKit page uses
the same column count. The settings dialog reuses the same row geometry and
scrolls the selection into view. A frame costs **~0.5 ms** at 1x and **~1.3 ms**
at 2.53x for a full-height window, and the ranking **~0.6–1.5 ms** over 5,000
objects, so a keystroke lands well under 10 ms.

The WebKit page (`document.js`, `--webkit`) is the same view model rendered by
WebKitGTK. It is prettier and much slower: `webkit_web_view_get_snapshot` costs
**50–325 ms** per frame on this stack, which is why it is no longer the default.
See `docs/TRAY-POPUP.md` for that host.

## Status

```sh
dominux launcher                  # the window
… --settings                      # open the settings dialog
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
usage, the reducer, the settings dialog, the reactive store, plugins and custom
actions, the `.desktop` parser, every catalog, the verbs, the keymap, the
renderer, the WebKit page and both run loops. Every scanner and the store take
their `read`/`list`/`inspect`/`load`/`timer` from the caller, so no test touches
a real `$HOME`, `$PATH`, `~/.ssh`, or a real timer.
