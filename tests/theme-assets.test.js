// theme-assets — the session copies the known theme files without listing the
// source directory, so embedded (compiled-in) assets work.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { ensure_theme, THEME_FILES } from '../tools/session/assets.js'

const root = `/tmp/dominux-theme-${Date.now()}`

await test('the theme list names every bundled theme file', async () => {
  for (const name of ['Xresources', 'alacritty.toml', 'kitty.conf', 'rofi.rasi']) {
    assert.ok(THEME_FILES.includes(name), `${name} is materialised`)
  }
})

await test('ensure_theme copies the known files and keeps a user edit', async () => {
  const source = `${root}/source`
  const target = `${root}/target`
  await mkdir(source)
  for (const name of THEME_FILES) await writeFile(`${source}/${name}`, `default ${name}\n`)
  await ensure_theme(source, target)
  assert.equal(await readFile(`${target}/Xresources`, { encoding: 'utf8' }), 'default Xresources\n')
  assert.equal(await readFile(`${target}/rofi.rasi`, { encoding: 'utf8' }), 'default rofi.rasi\n')
  await writeFile(`${target}/Xresources`, 'edited Xresources\n')
  await ensure_theme(source, target)
  assert.equal(
    await readFile(`${target}/Xresources`, { encoding: 'utf8' }),
    'edited Xresources\n',
    'a user edit survives',
  )
  await remove(root, { recursive: true })
})
