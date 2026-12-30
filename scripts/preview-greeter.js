import { mkdir, readFile, writeFile } from 'rt:io'
import { Command } from 'rt:process'
import { load_font } from '../src/bar/font/index.js'
import { palette_of } from '../src/bar/theme.js'
import { face_of } from '../src/greeter/assets.js'
import { create_model, type_text } from '../src/greeter/model.js'
import { create_greeter_painter } from '../src/greeter/paint.js'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const DIST = `${ROOT}/dist`
const FONT = new URL('../contrib/bundle/fonts/SauceCodeProNerdFontMono-Regular.ttf', import.meta.url).pathname
const SAMPLE = Object.freeze({ name: 'user', uid: 1000, gid: 1000, home: '/home/user', shell: '/bin/bash' })

const the_error = (error) => error
const the_null = () => null

const sample_model = () => {
  const model = create_model({ users: [SAMPLE] })
  type_text(model, 'hunter2')
  return model
}

const ppm_bytes = ({ width, height, pixels }) => {
  const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`)
  const rgb = new Uint8Array(width * height * 3)
  for (let index = 0; index < width * height; index++) {
    const at = index * 4
    rgb[index * 3] = pixels[at + 2]
    rgb[index * 3 + 1] = pixels[at + 1]
    rgb[index * 3 + 2] = pixels[at]
  }
  const out = new Uint8Array(header.length + rgb.length)
  out.set(header)
  out.set(rgb, header.length)
  return out
}

const convert = async (ppm, png) => {
  const result = await new Command('convert', {
    args: [ppm, png],
    stdin: 'null',
    stdout: 'null',
    stderr: 'null',
  }).output().catch(the_error)
  return result instanceof Error || result.success !== true ? null : png
}

const render = async ({ name, width, height, scale, face }) => {
  const painter = create_greeter_painter({ width, height, scale, palette: palette_of({}), face })
  const frame = painter.paint(sample_model())
  const ppm = `${DIST}/greeter-preview${name}.ppm`
  const png = `${DIST}/greeter-preview${name}.png`
  await writeFile(ppm, ppm_bytes({ width, height, pixels: frame }))
  const converted = await convert(ppm, png)
  console.log(`greeter-preview: ${ppm}`)
  console.log(`greeter-preview: ${converted ?? `${png} (ImageMagick convert unavailable)`}`)
  return { ppm, png: converted }
}

const bytes = await readFile(FONT).catch(the_null)
const font = bytes === null ? null : load_font(bytes)
const face = font instanceof Error ? null : face_of(font)

await mkdir(DIST).catch(the_null)
await render({ name: '', width: 1920, height: 1080, scale: 2, face })
await render({ name: '-1x', width: 956, height: 1011, scale: 1, face })
