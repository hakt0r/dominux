import { test, assert } from 'test:runner'
import { readFile } from 'rt:io'
import { MARK_GAP, MARK_OFFSET, MARK_SIZE, wallpaper_lockup } from '../contrib/wallpaper/lockup.js'

const SRC_URL = new URL('../contrib/wallpaper/dominux.html', import.meta.url)
const LOCKUP_URL = new URL('../contrib/wallpaper/lockup.js', import.meta.url)

await test('the wallpaper lockup is centered horizontally and vertically', () => {
  const width = 2560
  const height = 1600
  const titleWidth = 340
  const layout = wallpaper_lockup(width, height, titleWidth)
  const left = layout.mark.x
  const right = layout.title.x + titleWidth
  assert.ok(Math.abs((left + right) / 2 - width / 2) <= 0.5, 'the mark and wordmark sit centered on the screen')
  assert.ok(Math.abs(layout.centerX - width / 2) <= 0.5, 'the lockup records the screen center')
  assert.equal(layout.title.x - layout.mark.x, MARK_SIZE + MARK_OFFSET + MARK_GAP, 'the mark gap is preserved')
  assert.equal(layout.title.y, height / 2, 'the wordmark baseline is centered vertically')
  assert.equal(layout.mark.y, height / 2 - 26, 'the mark sits above the baseline')
  assert.equal(layout.tagline.y, height / 2 + 30, 'the tagline sits below the baseline')
  assert.ok(left > 0 && right < width, 'the lockup stays inside the canvas')
})

await test('the wallpaper source draws the centered lockup instead of a bottom-left mark', async () => {
  const html = await readFile(SRC_URL.pathname, { encoding: 'utf8' })
  assert.ok(html.includes("from './lockup.js'"), 'the canvas imports the shared lockup geometry')
  assert.ok(html.includes('wallpaper_lockup('), 'the canvas uses the centered layout')
  assert.ok(!html.includes('W * 0.062'), 'the old bottom-left x offset is gone')
  assert.ok(!html.includes('H - H * 0.118'), 'the old bottom-left y offset is gone')
  const source = await readFile(LOCKUP_URL.pathname, { encoding: 'utf8' })
  assert.ok(source.includes('(width - blockWidth) / 2'), 'the lockup centers on the canvas width')
})
