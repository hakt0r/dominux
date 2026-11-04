# Plan — system control bar, provider applets, notification center, Quicksilver launcher

Target: 0.8.0. Everything below runs on the live session (`host1.local`, `:1`,
2880×1800, 2×) and is verified there before a release is cut.

## 1. Bar layout

Left to right, at the panel's own refresh rate, entirely in the WGSL compute
pass (no CPU pixels, no readback):

```
workspaces │ identity │ ◆ notify │ [sensor graph + clock/date overlay] │ window title │ SNI icons │ audio │ bluetooth │ network │ energy │ account
```

- The clock/date is drawn **over** the sensor history graph, inset 20 logical px,
  in `theme.text` at 70 % opacity (not a separate column).
- The notification indicator pulses while notifications are unread. A new
  notification scrolls `app · summary` through the title zone toward the right in
  `theme.neon` (default `#eaff00`), fading out over the last ~48 px so it never
  paints over the tray icons or other text.
- Every applet whose state has a level draws that level as an arc in the
  background of **its own icon**, coloured by the semantic ramp
  (`good` < 0.6, `warn` < 0.85, `bad` otherwise). Audio additionally draws a
  short stereo level graph from `element.levels` (main output monitor and mic
  monitor, split across the available width).
- Providers are registered in the visual order `audio, bt, net, energy, account`
  and the strip is right-aligned; SNI icons stay to their left.

## 2. Provider element contract (`src/tray/provider.js`)

`element()` may return, in addition to `text`/`tone`/`title`:

| field | type | meaning |
| --- | --- | --- |
| `level` | `0..1 \| null` | the gauge drawn behind this icon |
| `levels` | `{sink:[l,r], source:[l,r]} \| null` | per-channel audio peaks |
| `badge` | integer | small count on the icon (notification, connected devices) |
| `pulse` | boolean | the bar animates this icon's glow |

## 3. Notifications are a provider

We own `org.freedesktop.Notifications`; the notification server is therefore a
tray provider like any other, not a special case in the bar.

`create_notifications()` keeps its D-Bus role and toast windows and additionally
returns:

- `provider()` → a tray provider (`id: 'notify'`) whose `element()` is the bell
  with `badge`/`pulse` and whose `menu()` is the notification centre: compact
  cards, action buttons, per-item dismiss, dismiss-all, and a form section for
  notifications that carry a prompt (confirmation or secret/PIN entry).
- `summary()` → `{ count, unread, seq, latest: {id, app, summary, body, tone} }`
  for the marquee and the pulse.
- `mark_seen()` — called when the centre opens.
- `ask(spec)` → `Promise<fields|null>`: renders a dialog in the notification
  window (title, body, `input`/`secret` field, confirm/cancel) and resolves with
  the submitted fields. Used by pairing agents and confirmations.
- Toast/centre documents accept fields and send them back as `fields` on the
  action message (same contract as tray menus).

## 4. Launcher — a Quicksilver-class commander

### Catalogs (object sources)

| source | objects |
| --- | --- |
| `desktop` | `.desktop` applications (existing) |
| `path` | executables in `$PATH` (existing) |
| `hosts` | `~/.ssh/config` hosts (existing) |
| `files` | XDG folders (`Desktop`, `Documents`, `Downloads`, `Music`, `Pictures`, `Videos`), `$HOME`, `/`, plus a bounded recursive scan of the media/doc folders |
| `media` | video/audio/picture files found by `files`, typed by extension + MIME |
| `collections` | named user collections from `~/.config/dominux/collections.json` |

Object types: `application`, `command`, `file`, `folder`, `host`, `media`,
`collection`. File-like payloads carry `{ path, mime, size, media }`.

Indexing is incremental and yields between directories, so the UI never blocks.
`--reindex` (and the control verb `reindex`) forces a scan; otherwise the cache
is reused and a background rescan runs while the launcher is hidden.

### Semantic actions

`open`, `open-with` (argument: application), `run`, `run-in-terminal`, `ssh`,
`reveal`, `play`, `view`, `edit`, `copy`, `move`, `rename`, `duplicate`, `trash`,
`compress`, `collection-run`. Actions may declare `fields` (inline form inputs);
`rename` for example asks for the new name. File verbs are implemented with
`rt:io` (trash goes to the XDG trash, never a CLI wrapper).

### Composition UI

Three stages, always visible as one sentence:
`Find ⟨object⟩ → Do ⟨action⟩ → With ⟨argument⟩`.

- Tab walks into the next stage; shift+Tab back; a stage has its own filter.
- The argument stage may be a collection, a folder (for copy/move), or an
  application (for open-with).
- Enter on a folder in the object stage descends into it, with a parent row to
  go back up.
- Actions with `fields` render inline inputs; Enter submits them with the
  effect.
- Rows show semantic nerd-font icons, type, size and a trailing action hint.

## 5. Ownership (disjoint write scopes)

| stream | files |
| --- | --- |
| bar | `src/bar/**`, `tests/bar*.test.js`, `tests/gauge-layout.test.js` |
| account + status | `src/tray/account/**`, `src/tray/net/status.js`, `src/tray/net/index.js` (element only), `src/tray/energy/menu.js` (element only), `src/tray/bt/menu.js` (element only) |
| notifications | `src/notify/**`, `tests/notify*.test.js` |
| launcher catalogs | `src/launcher/catalogs/**`, `src/launcher/{model,actions,catalog,load,match,cache,config,exec}.js`, launcher catalog tests |
| launcher UI | `src/launcher/{command,results,document,paint,keys,keymap,warm,control,main,surface,usage,trace}.js`, launcher UI tests |
| audio peaks | `native/pw*.{c,h}`, `src/tray/audio/{backend,state}.js`, audio tests |

Shared API changes (`provider.js` element fields) are landed before the streams
start; anything else that crosses a boundary is reported, not edited.
