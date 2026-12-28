// launcher desktop — the Desktop Entry spec as the launcher reads it:
// groups, locale, Exec quoting and field codes, precedence, visibility.

import { assert, test } from 'test:runner'
import {
  desktop_entry,
  expand_fields,
  parse_desktop,
  pick,
  split_exec,
  visible_in,
} from '../src/launcher/catalogs/desktop-entry.js'
import {
  application_dirs,
  data_dirs,
  desktop_id,
  scan_desktop,
  session_locale,
} from '../src/launcher/catalogs/desktop.js'

const DESKTOP = `# a comment
[Desktop Entry]
Type=Application
Name=Terminal
Name[de]=Terminal
Name[de_AT]=Terminal AT
GenericName=Terminal Emulator
Comment=Run commands
Exec=gnome-terminal %i %c %k %f
Icon=utilities-terminal
Terminal=true
Categories=System;TerminalEmulator;
Keywords=shell;prompt;
Actions=new-window;missing;

[Desktop Action new-window]
Name=New Window
Exec=gnome-terminal --window
`

const groups_of = (text = DESKTOP) => parse_desktop(text)

test('groups, comments, blank lines and suffixes are parsed', () => {
  const groups = groups_of()
  assert.equal(groups.size, 2)
  assert.equal(groups.get('Desktop Entry').get('Name'), 'Terminal')
  assert.equal(groups.get('Desktop Entry').get('Name[de]'), 'Terminal')
  assert.equal(groups.get('Desktop Action new-window').get('Exec'), 'gnome-terminal --window')
})

test('a value may contain an equals sign and a key may be dashed', () => {
  const groups = groups_of('[Desktop Entry]\nExec=sh -c a=b\nX-GNOME-Autostart=true\n')
  assert.equal(pick(groups.get('Desktop Entry'), 'Exec'), 'sh -c a=b')
  assert.equal(groups.get('Desktop Entry').get('X-GNOME-Autostart'), 'true')
})

test('keys before any group are ignored', () => {
  const groups = groups_of('Name=loose\n[Desktop Entry]\nName=real\n')
  assert.equal(groups.get('Desktop Entry').get('Name'), 'real')
  assert.equal(groups.has(''), false)
})

test('locale picking falls back from region to language to bare key', () => {
  const main = groups_of().get('Desktop Entry')
  assert.equal(pick(main, 'Name', 'de_AT.UTF-8'), 'Terminal AT')
  assert.equal(pick(main, 'Name', 'de_DE.UTF-8'), 'Terminal')
  assert.equal(pick(main, 'Name', 'fr'), 'Terminal')
  assert.equal(pick(main, 'GenericName', 'de'), 'Terminal Emulator')
  assert.equal(pick(main, 'Missing', 'de'), '')
})

test('exec quoting keeps spaces, undoes escapes and tolerates a missing quote', () => {
  assert.deepEqual(split_exec('  a   b  '), ['a', 'b'])
  assert.deepEqual(split_exec('"a b" c'), ['a b', 'c'])
  assert.deepEqual(split_exec('a "b \\"q\\" c" d'), ['a', 'b "q" c', 'd'])
  assert.deepEqual(split_exec('a "b c'), ['a', 'b c'])
  assert.deepEqual(split_exec(''), [])
})

test('field codes fill from the context and drop when there is nothing to give', () => {
  const args = ['run', '%i', '%c', '%k', '%f', '%%', '%d', 'plain']
  assert.deepEqual(expand_fields(args, { icon: 'ico', name: 'Name', path: '/p.desktop', file: null }), [
    'run',
    '--icon',
    'ico',
    'Name',
    '/p.desktop',
    '%',
    'plain',
  ])
  assert.deepEqual(expand_fields(['%f', '%U'], { file: '/tmp/a.txt' }), ['/tmp/a.txt', '/tmp/a.txt'])
  assert.deepEqual(expand_fields(['%i'], {}), [])
})

test('an application entry becomes a frozen record with its desktop actions', () => {
  const entry = desktop_entry(groups_of(), { id: 'term.desktop', path: '/x/term.desktop', locale: 'de' })
  assert.equal(entry.name, 'Terminal')
  assert.equal(entry.genericName, 'Terminal Emulator')
  assert.equal(entry.terminal, true)
  assert.deepEqual(entry.categories, ['System', 'TerminalEmulator'])
  assert.deepEqual(entry.keywords, ['shell', 'prompt'])
  assert.equal(entry.actions.length, 1)
  assert.deepEqual({ ...entry.actions[0] }, { id: 'new-window', label: 'New Window', exec: 'gnome-terminal --window' })
  assert.ok(Object.isFrozen(entry))
})

test('non-application types and entries without Exec are rejected', () => {
  assert.equal(desktop_entry(groups_of('[Desktop Entry]\nType=Link\nURL=http://x\n')), null)
  assert.equal(desktop_entry(groups_of('[Desktop Entry]\nName=NoExec\n')), null)
  assert.equal(desktop_entry(groups_of('[Other]\nName=x\n')), null)
})

test('visibility honours NotShowIn and OnlyShowIn when a session is declared', () => {
  const entry = desktop_entry(groups_of('[Desktop Entry]\nName=a\nExec=a\nOnlyShowIn=GNOME;\n'))
  assert.equal(visible_in(entry, null), true)
  assert.equal(visible_in(entry, ['GNOME', 'i3']), true)
  assert.equal(visible_in(entry, ['dominux']), false)
  const hidden = desktop_entry(groups_of('[Desktop Entry]\nName=a\nExec=a\nNotShowIn=i3;\n'))
  assert.equal(visible_in(hidden, ['i3']), false)
  assert.equal(visible_in(hidden, ['dominux']), true)
})

test('XDG data dirs put the user directory first', () => {
  const read = (key) => ({ HOME: '/home/u', XDG_DATA_HOME: null, XDG_DATA_DIRS: '/usr/local/share:/usr/share' })[key]
  assert.deepEqual(data_dirs(read), ['/home/u/.local/share', '/usr/local/share', '/usr/share'])
  assert.deepEqual(application_dirs(read), [
    '/home/u/.local/share/applications',
    '/usr/local/share/applications',
    '/usr/share/applications',
  ])
  assert.equal(session_locale((key) => ({ LANG: 'de_DE.UTF-8' })[key]), 'de_DE.UTF-8')
  assert.equal(desktop_id('sub/x.desktop'), 'sub-x.desktop')
})

const scan = (files, options = {}) =>
  scan_desktop({
    dirs: ['/data/applications'],
    list: async (dir) => (dir === '/data/applications' ? Object.keys(files) : []),
    read: async (path) => files[path.split('/').pop()] ?? null,
    locale: 'C',
    ...options,
  })

test('a scan builds objects, skips hidden entries and carries the exec payload', async () => {
  const objects = await scan({
    'term.desktop': DESKTOP,
    'hidden.desktop': '[Desktop Entry]\nName=Ghost\nExec=ghost\nNoDisplay=true\n',
    'link.desktop': '[Desktop Entry]\nType=Link\nName=Link\nURL=http://x\n',
  })
  assert.equal(objects.length, 1)
  const object = objects[0]
  assert.equal(object.id, 'app:term.desktop')
  assert.equal(object.type, 'application')
  assert.equal(object.label, 'Terminal')
  assert.equal(object.detail, 'Terminal Emulator')
  assert.deepEqual(object.payload.argv, ['gnome-terminal', '%i', '%c', '%k', '%f'])
  assert.equal(object.payload.terminal, true)
  assert.equal(object.payload.actions[0].id, 'new-window')
})

test('the first XDG directory wins even when its entry is hidden', async () => {
  const texts = {
    '/a/applications/term.desktop': '[Desktop Entry]\nName=Ghost\nExec=ghost\nHidden=true\n',
    '/b/applications/term.desktop': DESKTOP,
    '/b/applications/other.desktop': '[Desktop Entry]\nName=Other\nExec=other\n',
  }
  const listing = {
    '/a/applications': ['term.desktop'],
    '/b/applications': ['term.desktop', 'other.desktop'],
  }
  const objects = await scan_desktop({
    dirs: ['/a/applications', '/b/applications'],
    list: async (dir) => listing[dir] ?? [],
    read: async (path) => texts[path] ?? null,
  })
  assert.deepEqual(objects.map((object) => object.label), ['Other'])
})

test('a failing read is skipped instead of aborting the scan', async () => {
  const objects = await scan_desktop({
    dirs: ['/data/applications'],
    list: async () => ['gone.desktop', 'ok.desktop'],
    read: async (path) => (path.endsWith('gone.desktop') ? null : DESKTOP),
  })
  assert.equal(objects.length, 1)
})
