// launcher document — the page shell and the renderer that ships to WebKit.

import { test, assert } from 'test:runner'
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

test('the cursor row is marked and rows carry their index and chips', () => {
  const html = client_render({ ...VIEW, panes: VIEW.panes.map((pane) => ({
    ...pane,
    rows: pane.role === 'action'
      ? [row('Open', '', 'file', { hint: 'Open' }), row('Play', 'video/mp4', 'media', { hint: 'Play' })]
      : pane.rows,
  })) })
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
      pane.role === 'action' ? { ...pane, rows: [row('Terminal', '', 'application', { icon: '\uf120' })] } : pane,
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
  assert.ok(html.includes('>••••<'))
  assert.ok(!html.includes('>1234<'))
  assert.equal((html.match(/class="row form is-on"/g) ?? []).length, 1)
})

test('the footer hint follows the stage and is clamped', () => {
  const at = (stage) => client_render({ ...VIEW, stage }).split('<footer>')[1].split('</footer>')[0]
  assert.equal(at(0), 'enter run/browse · tab verbs · esc close')
  assert.equal(at(1), 'enter run · tab argument · shift+tab back')
  assert.equal(at(99), 'enter run · shift+tab back · esc close')
  assert.equal(at(-4), 'enter run/browse · tab verbs · esc close')
})

test('an open form swaps the footer for the field keys', () => {
  const form = { action: 'rename', index: 0, fields: [{ label: 'Name', secret: false, value: '', active: true }] }
  const view = { ...VIEW, panes: VIEW.panes.map((pane) => (pane.role === 'action' ? { ...pane, form } : pane)) }
  assert.equal(client_render(view).split('<footer>')[1].split('</footer>')[0], 'enter submit · tab field · esc cancel')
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
