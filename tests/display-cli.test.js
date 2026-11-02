// display — the CLI reads and sets the scale file, and remembers the dpi for
// the next session.

import { test, assert } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { run } from '../tools/cli/display.js'

let counter = 0

const temp = async () => {
  const root = `/tmp/dominux-display-${Date.now()}-${counter++}`
  await mkdir(root)
  await mkdir(`${root}/run`)
  return {
    root,
    display_file: `${root}/run/dominux/display.json`,
    config_file: `${root}/config/dominux/session.json`,
  }
}

const invoke = async (argv, paths, flags = {}) => {
  const out = []
  const err = []
  const options = { ...paths, out: (line) => out.push(line), err: (line) => err.push(line) }
  const code = await run(argv, flags, options)
  return { code, out, err }
}

const read_json = async (path) => JSON.parse(await readFile(path, { encoding: 'utf8' }))

const cleanup = (paths) => remove(paths.root, { recursive: true })

const expect_milli = async (paths, milli, dpi) => {
  const record = await read_json(paths.display_file)
  assert.equal(record.milli, milli)
  assert.equal(record.dpi, dpi)
}

await test('display with no file reports the 1.00x default', async () => {
  const paths = await temp()
  const { code, out } = await invoke([], paths)
  assert.equal(code, 0)
  assert.equal(out[0], `1.00x  (1000 milli, 96 dpi)  ${paths.display_file}  (default; no file)`)
  await cleanup(paths)
})

await test('display with a file prints the stored scale', async () => {
  const paths = await temp()
  await invoke(['scale', '1.5'], paths)
  const { code, out } = await invoke([], paths)
  assert.equal(code, 0)
  assert.equal(out[0], `1.50x  (1500 milli, 144 dpi)  ${paths.display_file}`)
  await cleanup(paths)
})

await test('scale 1.5 writes 1500 milli and 144 dpi', async () => {
  const paths = await temp()
  const { code } = await invoke(['scale', '1.5'], paths)
  assert.equal(code, 0)
  await expect_milli(paths, 1500, 144)
  await cleanup(paths)
})

await test('scale 150% writes 1500 milli and 144 dpi', async () => {
  const paths = await temp()
  const { code } = await invoke(['scale', '150%'], paths)
  assert.equal(code, 0)
  await expect_milli(paths, 1500, 144)
  await cleanup(paths)
})

await test('scale 144dpi writes 1500 milli and 144 dpi', async () => {
  const paths = await temp()
  const { code } = await invoke(['scale', '144dpi'], paths)
  assert.equal(code, 0)
  await expect_milli(paths, 1500, 144)
  await cleanup(paths)
})

await test('a bare factor is shorthand for scale', async () => {
  const paths = await temp()
  const { code } = await invoke(['1.25'], paths)
  assert.equal(code, 0)
  await expect_milli(paths, 1250, 120)
  await cleanup(paths)
})

await test('--json prints the milli, dpi and path record', async () => {
  const paths = await temp()
  await invoke(['scale', '1.5'], paths)
  const { out } = await invoke([], paths, { json: true })
  assert.deepEqual(JSON.parse(out[0]), { milli: 1500, dpi: 144, path: paths.display_file })
  await cleanup(paths)
})

await test('scale remembers the dpi in session.json without dropping other keys', async () => {
  const paths = await temp()
  await mkdir(`${paths.root}/config`)
  await mkdir(`${paths.root}/config/dominux`)
  await writeFile(paths.config_file, JSON.stringify({ display: 2, dpi: 96, session: 'minimal' }) + '\n')
  const { code } = await invoke(['scale', '150%'], paths)
  assert.equal(code, 0)
  const config = await read_json(paths.config_file)
  assert.equal(config.dpi, 144)
  assert.equal(config.display, 2)
  assert.equal(config.session, 'minimal')
  await cleanup(paths)
})

await test('an unparsable scale exits 2 and leaves the file untouched', async () => {
  const paths = await temp()
  await invoke(['scale', '1.5'], paths)
  const before = await readFile(paths.display_file, { encoding: 'utf8' })
  const { code, err } = await invoke(['scale', 'banana'], paths)
  assert.equal(code, 2)
  assert.equal(err.length, 1)
  assert.equal(await readFile(paths.display_file, { encoding: 'utf8' }), before)
  await cleanup(paths)
})

await test('an unknown subcommand exits 2 with one error line', async () => {
  const paths = await temp()
  const { code, err } = await invoke(['wat'], paths)
  assert.equal(code, 2)
  assert.equal(err.length, 1)
  await cleanup(paths)
})

await test('scale with no value exits 2', async () => {
  const paths = await temp()
  const { code, err } = await invoke(['scale'], paths)
  assert.equal(code, 2)
  assert.equal(err.length, 1)
  await cleanup(paths)
})
