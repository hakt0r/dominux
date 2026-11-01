// launcher document — the page shell and the renderer that ships to WebKit.

import { test, assert } from 'test:runner'
import { apply_script, client_render, launcher_document, monogram } from '../src/launcher/document.js'

const row = (label, detail = '', kind = '') => ({ label, detail, icon: '', kind })

const VIEW = Object.freeze({
  title: 'dominux launcher',
  subtitle: '5 objects · 4 actions',
  stage: 1,
  panes: [
    { role: 'object', open: true, active: false, query: 'term', cursor: 0, chosen: 'Terminal', rows: [] },
    {
      role: 'action',
      open: true,
      active: true,
      query: '',
      cursor: 1,
      chosen: '',
      rows: [row('Open'), row('Open <With>', 'a & b', 'application')],
    },
    { role: 'indirect', open: false, active: false, query: '', cursor: 0, chosen: '', rows: [] },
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

test('only open panes render, and only the active one has rows', () => {
  const html = client_render(VIEW)
  assert.equal((html.match(/class="pane/g) ?? []).length, 2)
  assert.ok(html.includes('class="pane" data-role="object"'))
  assert.ok(html.includes('class="pane is-active" data-role="action"'))
  assert.ok(!html.includes('data-role="indirect"'))
  assert.equal((html.match(/<ol class="rows">/g) ?? []).length, 1)
})

test('a locked pane shows its chosen value instead of a query', () => {
  const html = client_render(VIEW)
  assert.ok(html.includes('<span class="q">Terminal</span>'))
  assert.ok(!html.includes('<span class="q">term</span>'))
})

test('the cursor row is marked and rows carry their index', () => {
  const html = client_render(VIEW)
  assert.ok(html.includes('<li class="row" data-index="0">'))
  assert.ok(html.includes('<li class="row is-on" data-index="1">'))
})

test('every label and detail is escaped', () => {
  const html = client_render(VIEW)
  assert.ok(html.includes('Open &lt;With&gt;'))
  assert.ok(html.includes('a &amp; b'))
  assert.ok(!html.includes('<With>'))
})

test('the footer hint follows the stage and is clamped', () => {
  const at = (stage) => client_render({ ...VIEW, stage }).split('<footer>')[1].split('</footer>')[0]
  assert.equal(at(0), 'enter run · tab actions · esc close')
  assert.equal(at(1), 'enter run · tab argument · shift+tab back')
  assert.equal(at(99), 'enter run · shift+tab back · esc close')
  assert.equal(at(-4), 'enter run · tab actions · esc close')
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
