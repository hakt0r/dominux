// launcher document — the page shell and the renderer that ships to WebKit.

import { assert, test } from 'test:runner'
import { apply_script, client_render, launcher_document, monogram } from '../src/launcher/document.js'

const row = (label, detail = '', kind = '', extra = {}) => ({ label, detail, icon: '', kind, hint: '', ...extra })

const VIEW = Object.freeze({
  title: 'dominux launcher',
  subtitle: '5 objects · 4 actions',
  stage: 1,
  panes: [
    {
      role: 'object',
      open: true,
      pending: false,
      active: false,
      query: 'term',
      cursor: 0,
      chosen: 'Terminal',
      rows: [],
      form: null,
    },
    {
      role: 'action',
      open: true,
      pending: false,
      active: true,
      query: '',
      cursor: 1,
      chosen: '',
      rows: [row('Open'), row('Open <With>', 'a & b', 'application')],
      form: null,
    },
    {
      role: 'indirect',
      open: true,
      pending: true,
      active: false,
      query: '',
      cursor: 0,
      chosen: '',
      rows: [],
      form: null,
    },
  ],
})

test('the monogram is the first letter or digit, uppercased', () => {
  assert.equal(monogram('Terminal'), 'T')
  assert.equal(monogram('  term'), 'T')
  assert.equal(monogram('7z'), '7')
  assert.equal(monogram('★ app'), 'A')
  assert.equal(monogram(''), '?')
  assert.equal(monogram(null), '?')
})

test('the sentence always renders three joined panes with their role chips', () => {
  const html = client_render(VIEW)
  assert.equal((html.match(/class="pane/g) ?? []).length, 3)
  assert.ok(html.includes('data-role="object"'))
  assert.ok(html.includes('data-role="action"'))
  assert.ok(html.includes('data-role="indirect"'))
  assert.ok(html.includes('<span class="role">find</span>'))
  assert.ok(html.includes('<span class="role">do</span>'))
  assert.ok(html.includes('<span class="role">with</span>'))
  assert.equal((html.match(/class="arrow"/g) ?? []).length, 2)
  assert.ok(html.includes('class="pane is-active" data-role="action"'))
  assert.ok(html.includes('class="pane is-pending" data-role="indirect"'))
})

test('a partial view still renders the whole Find → Do → With sentence', () => {
  const html = client_render({ ...VIEW, panes: [VIEW.panes[0]] })
  assert.equal((html.match(/data-role="/g) ?? []).length, 3)
  assert.ok(html.includes('data-role="object"'))
  assert.ok(html.includes('data-role="action"'))
  assert.ok(html.includes('data-role="indirect"'))
  assert.ok(html.includes('<span class="q is-ghost">verb</span>'))
  assert.ok(html.includes('<span class="q is-ghost">argument</span>'))
})

test('an empty view still grows the future panes as pending', () => {
  const html = client_render({ title: '', subtitle: '', stage: 0, panes: [] })
  assert.equal((html.match(/class="pane is-pending"/g) ?? []).length, 3)
  assert.equal((html.match(/data-role="/g) ?? []).length, 3)
})

test('the selected row is a restrained accent, not a solid fill', () => {
  const css = launcher_document(VIEW)
  const rule = /\.row\.is-on\{([^}]*)\}/.exec(css)
  assert.ok(rule !== null)
  const body = rule[1]
  assert.ok(body.includes('inset 2px 0 0 var(--accent)'))
  assert.ok(body.includes('background:rgba(255,255,255,.08)'))
  assert.ok(!body.includes('background:var(--accent)'))
  assert.ok(!/(background:[^;]*)(4ade80|22d3ee)/i.test(body))
})

test('the page floats on the theme palette with a translucent panel', () => {
  const css = launcher_document(VIEW)
  assert.ok(css.includes('border-radius:14px'))
  assert.ok(css.includes('box-shadow:0 24px 60px'))
  assert.ok(css.includes('background:linear-gradient'))
  assert.ok(css.includes('--panel:#12121d;'))
  assert.ok(css.includes('--panel-alpha:rgba(18,18,29,0.92);'))
  assert.ok(css.includes('var(--panel-alpha)'))
})

test('only the active pane has rows', () => {
  const html = client_render(VIEW)
  assert.equal((html.match(/<ol class="rows">/g) ?? []).length, 1)
  assert.ok(html.includes('<li class="row" data-index="0">'))
})

test('a locked pane shows its chosen value and a pending pane its placeholder', () => {
  const html = client_render(VIEW)
  assert.ok(html.includes('<span class="q">Terminal</span>'))
  assert.ok(!html.includes('<span class="q">term</span>'))
  assert.ok(html.includes('<span class="q is-ghost">argument</span>'))
})

test('a windowed pane renders global indices and marks the global cursor', () => {
  const view = {
    ...VIEW,
    stage: 0,
    panes: VIEW.panes.map((pane) =>
      pane.role === 'object'
        ? { ...pane, active: true, pending: false, cursor: 5, offset: 4, rows: [row('Fourth'), row('Fifth')] }
        : { ...pane, active: false }
    ),
  }
  const html = client_render(view)
  assert.ok(html.includes('<li class="row" data-index="4">'))
  assert.ok(html.includes('<li class="row is-on" data-index="5">'))
  assert.ok(!html.includes('data-index="0"'))
})

test('the cursor row is marked and rows carry their index and chips', () => {
  const html = client_render({
    ...VIEW,
    panes: VIEW.panes.map((pane) => ({
      ...pane,
      rows: pane.role === 'action'
        ? [row('Open', '', 'file', { hint: 'Open' }), row('Play', 'video/mp4', 'media', { hint: 'Play' })]
        : pane.rows,
    })),
  })
  assert.ok(html.includes('<li class="row" data-index="0">'))
  assert.ok(html.includes('<li class="row is-on" data-index="1">'))
  assert.ok(html.includes('<span class="chip">file</span>'))
  assert.ok(html.includes('<span class="chip">media</span>'))
  assert.ok(html.includes('<span class="hint">Open</span>'))
})

test('a row prefers the semantic icon over the monogram', () => {
  const icon = client_render({
    ...VIEW,
    panes: VIEW.panes.map((pane) =>
      pane.role === 'action' ? { ...pane, rows: [row('Terminal', '', 'application', { icon: '\uf120' })] } : pane
    ),
  })
  assert.ok(icon.includes('\uf120'))
  assert.ok(!icon.includes('>T<'))
})

test('every label and detail is escaped', () => {
  const html = client_render(VIEW)
  assert.ok(html.includes('Open &lt;With&gt;'))
  assert.ok(html.includes('a &amp; b'))
  assert.ok(!html.includes('<With>'))
})

test('a fields action renders a labelled inline form with a secret mask', () => {
  const form = {
    action: 'rename',
    index: 1,
    fields: [
      { label: 'Name', secret: false, value: 'draft', active: false },
      { label: 'PIN', secret: true, value: '1234', active: true },
    ],
  }
  const html = client_render({
    ...VIEW,
    panes: VIEW.panes.map((pane) => (pane.role === 'action' ? { ...pane, rows: [], form } : pane)),
  })
  assert.ok(html.includes('<ol class="rows form">'))
  assert.ok(html.includes('>Name<'))
  assert.ok(html.includes('>draft<'))
  assert.ok(html.includes('>PIN<'))
  assert.ok(html.includes('>****<'))
  assert.ok(!html.includes('>1234<'))
  assert.equal((html.match(/class="row form is-on"/g) ?? []).length, 1)
})

test('the footer hint follows the stage and shows the active count', () => {
  const at = (stage) => client_render({ ...VIEW, stage }).split('<footer>')[1].split('</footer>')[0]
  assert.ok(at(0).startsWith('<span>enter run/browse · tab verbs · esc close</span>'))
  assert.ok(at(0).includes('<span class="count">2 results</span>'))
  assert.ok(at(1).startsWith('<span>enter run · tab argument · shift+tab back</span>'))
  assert.ok(at(99).startsWith('<span>enter run · shift+tab back · esc close</span>'))
  assert.ok(at(-4).startsWith('<span>enter run/browse · tab verbs · esc close</span>'))
})

test('an open form swaps the footer for the field keys', () => {
  const form = { action: 'rename', index: 0, fields: [{ label: 'Name', secret: false, value: '', active: true }] }
  const view = { ...VIEW, panes: VIEW.panes.map((pane) => (pane.role === 'action' ? { ...pane, form } : pane)) }
  const footer = client_render(view).split('<footer>')[1].split('</footer>')[0]
  assert.ok(footer.startsWith('<span>enter submit · tab field · esc cancel</span>'))
})

test('an active pane with no rows renders an empty state', () => {
  const view = {
    ...VIEW,
    stage: 0,
    panes: VIEW.panes.map((pane) =>
      pane.role === 'object'
        ? { ...pane, active: true, pending: false, query: 'zzz', rows: [], total: 0 }
        : { ...pane, active: false }
    ),
  }
  const html = client_render(view)
  assert.ok(html.includes('<div class="empty">'))
  assert.ok(html.includes('<span class="t">No matches</span>'))
  assert.ok(html.includes('Nothing matched &quot;zzz&quot;'))
})

test('a monogram fallback is used for an icon name, while a single glyph stays', () => {
  const html = client_render({
    ...VIEW,
    panes: VIEW.panes.map((pane) =>
      pane.role === 'action'
        ? { ...pane, rows: [row('Terminal', '', 'application', { icon: 'utilities-terminal' })] }
        : pane
    ),
  })
  assert.ok(html.includes('>T<'))
})

test('the document carries the theme, the client renderer and the first view', () => {
  const html = launcher_document(VIEW)
  assert.ok(html.startsWith('<!doctype html>'))
  assert.ok(html.includes('--panel:#12121d;'))
  assert.ok(html.includes('id="app"'))
  assert.ok(html.includes('const render = (view) =>'))
  assert.ok(html.includes('window.dominux_apply = (value) =>'))
  assert.ok(html.includes('"title":"dominux launcher"'))
  assert.ok(html.includes('apply({'))
  assert.ok(html.includes('overflow:hidden'))
  assert.ok(html.includes('::-webkit-scrollbar'))
})

test('a theme override reaches the stylesheet', () => {
  const html = launcher_document(VIEW, { accent: '#ff0000' })
  assert.ok(html.includes('--accent:#ff0000;'))
  assert.ok(html.includes('--panel:#12121d;'))
})

test('a document cannot break out of its script tag', () => {
  const hostile = { ...VIEW, subtitle: '</script><script>alert(1)</script>' }
  const html = launcher_document(hostile)
  assert.ok(!html.includes('</script><script>alert(1)'))
  assert.ok(html.includes('\\u003c/script'))
})

test('the apply script round-trips the view model', () => {
  const script = apply_script(VIEW)
  assert.ok(script.startsWith('window.dominux_apply('))
  assert.ok(script.endsWith(')'))
  assert.deepEqual(JSON.parse(script.slice('window.dominux_apply('.length, -1)), VIEW)
})

test('an empty view still renders a shell', () => {
  const html = client_render({ title: '', subtitle: '', stage: 0, panes: [] })
  assert.ok(html.includes('<header>'))
  assert.ok(html.includes('<footer>'))
  assert.ok(!html.includes('<ol class="rows">'))
})

test('the settings dialog renders its rows, toggles and hint in place of the sentence', () => {
  const dialog = {
    title: 'Launcher settings',
    index: 1,
    total: 4,
    rows: [
      {
        key: 'sources.desktop',
        label: 'Applications',
        detail: 'catalog source',
        kind: 'toggle',
        value: true,
        active: false,
      },
      { key: 'maxRows', label: 'Visible rows', detail: '3 to 40', kind: 'number', value: '9', active: true },
      {
        key: 'sources.path',
        label: 'Commands',
        detail: 'catalog source',
        kind: 'toggle',
        value: false,
        active: false,
      },
      { key: '__save', label: 'Save <changes>', detail: '', kind: 'action', value: '', active: false },
    ],
  }
  const html = client_render({ ...VIEW, dialog })
  assert.ok(html.includes('<main class="dialog">'))
  assert.ok(!html.includes('class="sentence"'))
  assert.ok(html.includes('Launcher settings'))
  assert.ok(html.includes('2/4'))
  assert.ok(html.includes('<span class="val">[x]</span>'))
  assert.ok(html.includes('<span class="val">[ ]</span>'))
  assert.ok(html.includes('Save &lt;changes&gt;'))
  assert.equal((html.match(/class="row dlg is-on"/g) ?? []).length, 1)
  assert.ok(html.includes('<span>enter toggle/save · tab move · space toggle · esc cancel</span>'))
  assert.ok(!html.includes('results</span>'))
})
