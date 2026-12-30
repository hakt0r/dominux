// site-mirror — the GitHub Pages staging step rewrites every canonical base to
// the mirror base and refuses a staging tree whose artifact is missing.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, stat, writeFile } from 'rt:io'
import { run } from '../tools/cli/exec.js'

const SCRIPT = new URL('../scripts/site-mirror.sh', import.meta.url).pathname
const CANONICAL = 'https://dominux.hktr.de'
const BASE = 'https://mirror.example/dominux'
const ARTIFACT = 'dominux-1.0.0-linux-x86_64.gz'

let serial = 0
const temp_dir = async () => {
  const dir = `/tmp/dominux-site-mirror-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}
const the_error = (error) => error
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const write = (path, text) => writeFile(path, encoder.encode(text))
const read = async (path) => decoder.decode(await readFile(path))

const fixture = async (dir, { artifact = true } = {}) => {
  const source = `${dir}/src`
  await mkdir(`${source}/assets`)
  await mkdir(`${source}/releases`)
  await write(
    `${source}/index.html`,
    `<!doctype html><link rel="stylesheet" href="styles.css"><a href="${CANONICAL}/install.sh">install</a>`,
  )
  await write(`${source}/install.sh`, `#!/bin/sh\nHOMEPAGE=\${DOMINUX_HOMEPAGE:-${CANONICAL}}\n`)
  await write(
    `${source}/latest.json`,
    `{"version":"1.0.0","url":"${CANONICAL}/releases/${ARTIFACT}","sha256":"${'a'.repeat(64)}"}\n`,
  )
  await write(`${source}/SHA256SUMS`, `${'a'.repeat(64)}  ${ARTIFACT}\n`)
  await write(`${source}/assets/logo.svg`, '<svg/>')
  if (artifact) await write(`${source}/releases/${ARTIFACT}`, 'gz-data')
  return source
}

const stage = (source, target) =>
  run([
    'sh', SCRIPT, 'stage',
    '--source', source,
    '--target', target,
    '--base', BASE,
    '--canonical', CANONICAL,
  ], { stderr: { encoding: 'utf8' } })

await test('stage rewrites the manifest, installer and page to the mirror base', async () => {
  const dir = await temp_dir()
  const target = `${dir}/mirror`
  try {
    const source = await fixture(dir)
    const result = await stage(source, target)
    assert.equal(result.success, true)
    const manifest = await read(`${target}/latest.json`)
    assert.ok(manifest.includes(`${BASE}/releases/${ARTIFACT}`))
    assert.ok(!manifest.includes(CANONICAL))
    const installer = await read(`${target}/install.sh`)
    assert.ok(installer.includes(`HOMEPAGE=\${DOMINUX_HOMEPAGE:-${BASE}}`))
    assert.ok(!installer.includes(CANONICAL))
    const page = await read(`${target}/index.html`)
    assert.ok(page.includes(`${BASE}/install.sh`))
    assert.ok(page.includes('href="styles.css"'))
    assert.ok(!page.includes(CANONICAL))
    assert.ok(!((await stat(`${target}/.nojekyll`).catch(the_error)) instanceof Error))
    assert.equal(await read(`${target}/releases/${ARTIFACT}`), 'gz-data')
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('stage refuses a manifest whose artifact is missing', async () => {
  const dir = await temp_dir()
  const target = `${dir}/mirror`
  try {
    const source = await fixture(dir, { artifact: false })
    const result = await stage(source, target)
    assert.equal(result.success, false)
    assert.ok(result.stderr.includes(`mirror has no artifact: releases/${ARTIFACT}`))
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})
