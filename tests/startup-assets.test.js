// startup-assets — the session wrapper installs theme fonts and config without
// rebuilding the font cache when nothing changed, so startup does not pay for
// fc-cache on every launch.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { install_fonts } from '../tools/session/fonts.js'

const FACES = Object.freeze([
  'SauceCodeProNerdFontMono-Regular.ttf',
  'SauceCodeProNerdFontMono-Bold.ttf',
  'SauceCodeProNerdFontMono-Italic.ttf',
  'SauceCodeProNerdFontMono-BoldItalic.ttf',
  'LICENSE.txt',
])

const setup = async (root) => {
  const share = `${root}/share`
  await mkdir(`${share}/contrib/bundle/fonts`)
  for (const face of FACES) {
    await writeFile(`${share}/contrib/bundle/fonts/${face}`, `face:${face}`)
  }
  const calls = []
  const refresh = async (dir) => {
    calls.push(dir)
    return null
  }
  return {
    share,
    calls,
    options: {
      target: `${root}/fonts`,
      refresh,
      config: {
        conf: `${root}/config/fontconfig/conf.d/60-dominux-fonts.conf`,
        gtk: `${root}/config/gtk-3.0/settings.ini`,
      },
    },
  }
}

await test('the first install copies every face and builds the cache once', async () => {
  const root = `/tmp/dominux-fonts-${Date.now()}-a`
  const { share, calls, options } = await setup(root)
  const target = await install_fonts(share, options)
  assert.equal(target, options.target)
  assert.equal(calls.length, 1, 'fc-cache runs for a fresh install')
  assert.equal(calls[0], options.target)
  assert.equal(
    await readFile(`${target}/SauceCodeProNerdFontMono-Bold.ttf`, { encoding: 'utf8' }),
    'face:SauceCodeProNerdFontMono-Bold.ttf',
  )
  assert.ok((await readFile(options.config.conf, { encoding: 'utf8' })).includes('SauceCodePro Nerd Font Mono'))
  assert.ok((await readFile(options.config.gtk, { encoding: 'utf8' })).includes('gtk-font-name='))
  await remove(root, { recursive: true })
})

await test('an unchanged install skips fc-cache and keeps the faces intact', async () => {
  const root = `/tmp/dominux-fonts-${Date.now()}-b`
  const { share, calls, options } = await setup(root)
  await install_fonts(share, options)
  assert.equal(calls.length, 1)
  await install_fonts(share, options)
  assert.equal(calls.length, 1, 'a warm start does not rebuild the font cache')
  assert.equal(await readFile(`${options.target}/LICENSE.txt`, { encoding: 'utf8' }), 'face:LICENSE.txt')
  await remove(root, { recursive: true })
})

await test('a changed font face is recopied and refreshes the cache', async () => {
  const root = `/tmp/dominux-fonts-${Date.now()}-c`
  const { share, calls, options } = await setup(root)
  await install_fonts(share, options)
  await writeFile(`${share}/contrib/bundle/fonts/SauceCodeProNerdFontMono-Regular.ttf`, 'updated')
  await install_fonts(share, options)
  assert.equal(calls.length, 2, 'a font update rebuilds the cache')
  assert.equal(
    await readFile(`${options.target}/SauceCodeProNerdFontMono-Regular.ttf`, { encoding: 'utf8' }),
    'updated',
  )
  await remove(root, { recursive: true })
})

await test('a first-time fontconfig drop-in refreshes the cache even when faces match', async () => {
  const root = `/tmp/dominux-fonts-${Date.now()}-d`
  const { share, calls, options } = await setup(root)
  await install_fonts(share, options)
  await remove(options.config.conf)
  await install_fonts(share, options)
  assert.equal(calls.length, 2, 'the restored drop-in triggers a cache refresh')
  await remove(root, { recursive: true })
})

await test('a missing source face does not fail the install', async () => {
  const root = `/tmp/dominux-fonts-${Date.now()}-e`
  const { share, calls, options } = await setup(root)
  await remove(`${share}/contrib/bundle/fonts/LICENSE.txt`)
  const target = await install_fonts(share, options)
  assert.equal(calls.length, 1, 'the config install still triggers the cache')
  assert.equal(await readFile(`${target}/LICENSE.txt`, { encoding: 'utf8' }).then(() => true, () => false), false)
  await remove(root, { recursive: true })
})
