// site-version — the homepage caption and site docs follow src/version.js.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { VERSION } from '../src/version.js'

const decoder = new TextDecoder()
const the_error = (error) => error
const read = async (relative) =>
  decoder.decode(await readFile(new URL(relative, import.meta.url).pathname).catch(the_error))

await test('the homepage tour caption names the current version', async () => {
  const page = await read('../site/index.html')
  assert.ok(!(page instanceof Error))
  assert.ok(page.includes(`live demo · dominux ${VERSION}`))
})

await test('the site README names the current version', async () => {
  const readme = await read('../site/README.md')
  assert.ok(!(readme instanceof Error))
  assert.ok(readme.includes(`live dominux ${VERSION} screenshots`))
})

await test('the demo neofetch reads the installed version and falls back to the release', async () => {
  const script = await read('../scripts/demo-neofetch')
  assert.ok(!(script instanceof Error))
  assert.ok(script.includes('/usr/lib/dominux/src/version.js'))
  assert.ok(script.includes(`version=${VERSION}`))
})
