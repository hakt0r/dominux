// native-release — release/CI foundations: module selection, manifest staging,
// offline verification and reproducibility helpers.

import { assert, test } from 'test:runner'
import { Command } from 'rt:process'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { sha256 } from '../tools/cli/manifest.js'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const SCRIPTS = `${ROOT}/scripts`
const encoder = new TextEncoder()

let serial = 0

const the_error = (error) => error

const temp_dir = async (label) => {
  const dir = `/tmp/dominux-release-${label}-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}

const sh = (args, { cwd = ROOT, env = {} } = {}) =>
  new Command('sh', {
    args,
    cwd,
    env,
    stdout: { encoding: 'utf8' },
    stderr: { encoding: 'utf8' },
    stdin: 'null',
  }).output().catch(the_error)

const write_fixture = async (path, text) => {
  await mkdir(path.replace(/\/[^/]*$/, ''))
  await writeFile(path, text)
}

const exists = async (path) => !((await readFile(path).catch(the_error)) instanceof Error)

const library_script = (body) =>
  `set -eu
DOMINUX_STAGE_LIBRARY=1 . "$TEST_SCRIPTS/build-release.sh"
${body}
`

const run_library = (body, env) => sh(['-c', library_script(body)], { env: { TEST_SCRIPTS: SCRIPTS, ...env } })

const module_fixture = async (root, jsroot) => {
  await write_fixture(
    `${root}/src/main.js`,
    [
      "import { x } from 'rt:x11'",
      "import { y } from 'rt:auth'",
      "const z = import('rt:service')",
      "// import 'rt:gpu'",
      '',
    ].join('\n'),
  )
  await write_fixture(`${jsroot}/js/rt/x11.js`, "import { open } from './x11/channel.js'\n")
  await write_fixture(`${jsroot}/js/rt/x11/channel.js`, "import { read } from 'rt:ffi'\n")
  await write_fixture(`${jsroot}/js/rt/auth.js`, 'export const available = 1\n')
  await write_fixture(`${jsroot}/js/rt/ffi.js`, 'export const read = 1\n')
  const modules = `${root}/modules`
  await mkdir(modules)
  const specs = ['rt:auth', 'rt:ffi', 'rt:systemd', 'rt:gpu', 'rt:web']
  const lines = ['# jsrex modules v1', 'build test']
  for (const spec of specs) {
    const file = `lib${spec.replace(/[:/.-]/g, '_')}.so`
    await writeFile(`${modules}/${file}`, encoder.encode(spec))
    await writeFile(`${modules}/${file}.debug`, encoder.encode('debug'))
    lines.push(`${spec} ${file} ${await sha256(encoder.encode(spec))}`)
  }
  lines.push('package rt:http rt:auth rt:ffi')
  lines.push('package rt:net rt:gpu rt:auth')
  await writeFile(`${modules}/modules.manifest`, `${lines.join('\n')}\n`)
  return modules
}

await test('module selection keeps only import-reachable native modules and removes debug files', async () => {
  const root = await temp_dir('modules')
  const jsroot = await temp_dir('jsroot')
  const modules = await module_fixture(root, jsroot)
  const result = await run_library('prune_modules "$TEST_MODULES" "$TEST_ROOT" "$TEST_JSROOT" 0', {
    TEST_MODULES: modules,
    TEST_ROOT: root,
    TEST_JSROOT: jsroot,
  })
  assert.ok(!(result instanceof Error), String(result))
  assert.equal(result.code, 0, result.stderr)
  const manifest = await readFile(`${modules}/modules.manifest`, { encoding: 'utf8' })
  assert.match(manifest, /^rt:auth /m)
  assert.match(manifest, /^rt:ffi /m)
  assert.match(manifest, /^rt:web /m)
  assert.doesNotMatch(manifest, /^rt:systemd /m)
  assert.doesNotMatch(manifest, /^rt:gpu /m)
  assert.match(manifest, /^package rt:http rt:auth rt:ffi$/m)
  assert.doesNotMatch(manifest, /^package rt:net /m)
  assert.equal(await exists(`${modules}/librt_auth.so`), true)
  assert.equal(await exists(`${modules}/librt_ffi.so`), true)
  assert.equal(await exists(`${modules}/librt_web.so`), true)
  assert.equal(await exists(`${modules}/librt_gpu.so`), false)
  assert.equal(await exists(`${modules}/librt_systemd.so`), false)
  assert.equal(await exists(`${modules}/librt_auth.so.debug`), false)
  await remove(root, { recursive: true })
  await remove(jsroot, { recursive: true })
})

await test('--all-modules keeps every manifest module while still dropping debug files', async () => {
  const root = await temp_dir('all-modules')
  const jsroot = await temp_dir('jsroot-all')
  const modules = await module_fixture(root, jsroot)
  const result = await run_library('prune_modules "$TEST_MODULES" "$TEST_ROOT" "$TEST_JSROOT" 1', {
    TEST_MODULES: modules,
    TEST_ROOT: root,
    TEST_JSROOT: jsroot,
  })
  assert.ok(!(result instanceof Error), String(result))
  assert.equal(result.code, 0, result.stderr)
  const manifest = await readFile(`${modules}/modules.manifest`, { encoding: 'utf8' })
  for (const spec of ['rt:auth', 'rt:ffi', 'rt:systemd', 'rt:gpu', 'rt:web']) {
    assert.match(manifest, new RegExp(`^${spec.replace(/[:/.-]/g, '\\$&')} `, 'm'))
  }
  assert.equal(await exists(`${modules}/librt_gpu.so`), true)
  assert.equal(await exists(`${modules}/librt_gpu.so.debug`), false)
  await remove(root, { recursive: true })
  await remove(jsroot, { recursive: true })
})

const staging_fixture = async () => {
  const root = await temp_dir('stage-root')
  const jsroot = await temp_dir('stage-jsrex')
  await write_fixture(`${root}/LICENSE`, 'MIT\n')
  await write_fixture(`${root}/README.md`, '# dominux\n')
  await write_fixture(`${root}/THIRD_PARTY_NOTICES.md`, '# notices\n')
  await write_fixture(
    `${root}/native/libs.manifest`,
    await readFile(`${ROOT}/native/libs.manifest`, { encoding: 'utf8' }),
  )
  await write_fixture(`${root}/native/vendor/manifest.json`, JSON.stringify({ version: 1, vendors: [] }))
  await write_fixture(`${root}/native/vendor/sample/LICENSE`, 'MIT\n')
  await write_fixture(`${root}/native/vendor/sample/SOURCE`, 'sample\n')
  await write_fixture(`${jsroot}/third-party-notices.md`, '# jsrex notices\n')
  await write_fixture(`${jsroot}/LICENSE-MIT`, 'MIT\n')
  for (
    const name of [
      'libdominux.so',
      'libdominux-wl.so',
      'libdominux-popup.so',
      'libdominux-audio.so',
      'libdominux-bt.so',
    ]
  ) {
    await writeFile(`${root}/native/${name}`, encoder.encode(name))
  }
  return { root, jsroot }
}

await test('shared staging helpers write all 5 native libs, manifest, notices, jsrex notices and modules', async () => {
  const { root, jsroot } = await staging_fixture()
  const modules = await module_fixture(root, jsroot)
  const stage = `${root}/stage`
  await mkdir(stage)
  const result = await run_library(
    [
      'ROOT="$TEST_ROOT"',
      'JSREX_ROOT="$TEST_JSREX"',
      'FEATURES="wayland popup audio bt"',
      'STRIP=0',
      'AUDIT_LOG="$TEST_ROOT/audit.log"',
      'stage_native_libraries "$TEST_STAGE" "$TEST_ROOT/native/libs.manifest"',
      'stage_release_docs "$TEST_STAGE"',
      'stage_modules_from "$TEST_MODULES" "$TEST_STAGE/modules" "$TEST_ROOT" "$TEST_JSREX" 0',
    ].join('\n'),
    { TEST_ROOT: root, TEST_JSREX: jsroot, TEST_STAGE: stage, TEST_MODULES: modules },
  )
  assert.ok(!(result instanceof Error), String(result))
  assert.equal(result.code, 0, result.stderr)
  for (
    const name of [
      'libdominux.so.1',
      'libdominux-wl.so.1',
      'libdominux-popup.so.1',
      'libdominux-audio.so.1',
      'libdominux-bt.so.1',
    ]
  ) {
    assert.equal(await exists(`${stage}/native/${name}`), true, `${name} is staged`)
  }
  for (
    const path of [
      'native/libs.manifest',
      'THIRD_PARTY_NOTICES.md',
      'LICENSE',
      'README.md',
      'native/vendor/manifest.json',
      'native/vendor/sample/LICENSE',
      'native/vendor/sample/SOURCE',
      'jsrex/third-party-notices.md',
      'jsrex/LICENSE-MIT',
      'modules/modules.manifest',
    ]
  ) {
    assert.equal(await exists(`${stage}/${path}`), true, `${path} is staged`)
  }
  const manifest = await readFile(`${stage}/modules/modules.manifest`, { encoding: 'utf8' })
  assert.match(manifest, /^rt:auth /m)
  assert.match(manifest, /^rt:ffi /m)
  assert.doesNotMatch(manifest, /^rt:gpu /m)
  await remove(root, { recursive: true })
  await remove(jsroot, { recursive: true })
})

await test('feature selection stages only selected feature libs and rejects unknown features', async () => {
  const { root, jsroot } = await staging_fixture()
  const stage = `${root}/stage`
  await mkdir(stage)
  const selected = await run_library(
    [
      'ROOT="$TEST_ROOT"',
      'JSREX_ROOT="$TEST_JSREX"',
      'FEATURES="wayland"',
      'STRIP=0',
      'AUDIT_LOG="$TEST_ROOT/audit.log"',
      'stage_native_libraries "$TEST_STAGE" "$TEST_ROOT/native/libs.manifest"',
    ].join('\n'),
    { TEST_ROOT: root, TEST_JSREX: jsroot, TEST_STAGE: stage },
  )
  assert.ok(!(selected instanceof Error), String(selected))
  assert.equal(selected.code, 0, selected.stderr)
  assert.equal(await exists(`${stage}/native/libdominux.so.1`), true)
  assert.equal(await exists(`${stage}/native/libdominux-wl.so.1`), true)
  assert.equal(await exists(`${stage}/native/libdominux-popup.so.1`), false)
  assert.equal(await exists(`${stage}/native/libdominux-audio.so.1`), false)
  assert.equal(await exists(`${stage}/native/libdominux-bt.so.1`), false)
  const bad = await run_library(
    'ROOT="$TEST_ROOT"\nJSREX_ROOT="$TEST_JSREX"\nFEATURES="bogus"\nvalidate_features "$TEST_ROOT/native/libs.manifest"',
    {
      TEST_ROOT: root,
      TEST_JSREX: jsroot,
    },
  )
  assert.ok(!(bad instanceof Error), String(bad))
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /unknown native feature 'bogus'/)
  await remove(root, { recursive: true })
  await remove(jsroot, { recursive: true })
})

await test('offline vendor verification fails clearly when a pinned source is missing and passes when present', async () => {
  const root = await temp_dir('vendor')
  const vendor = `${root}/vendor`
  const manifest = `${root}/manifest.json`
  const archive_bytes = encoder.encode('pinned-source')
  const hash = await sha256(archive_bytes)
  await mkdir(`${vendor}/sample`)
  await write_fixture(`${vendor}/sample/LICENSE`, 'MIT\n')
  await write_fixture(`${vendor}/sample/SOURCE`, `sha256 ${hash}\n`)
  await write_fixture(
    manifest,
    JSON.stringify({
      version: 1,
      vendors: [{
        name: 'sample',
        version: '1.0',
        license: 'MIT',
        linkage: 'static',
        source_sha256: hash,
        archive: 'sample.tar.xz',
      }],
    }),
  )
  const missing = await sh([
    'scripts/vendor.sh',
    '--verify',
    '--offline',
    '--manifest',
    manifest,
    '--vendor-dir',
    vendor,
  ])
  assert.ok(!(missing instanceof Error), String(missing))
  assert.notEqual(missing.code, 0)
  assert.match(missing.stderr, /pinned source missing in offline mode/)
  assert.match(missing.stderr, /--no-network/)
  await writeFile(`${vendor}/sample/sample.tar.xz`, archive_bytes)
  const present = await sh([
    'scripts/vendor.sh',
    '--verify',
    '--offline',
    '--manifest',
    manifest,
    '--vendor-dir',
    vendor,
  ])
  assert.ok(!(present instanceof Error), String(present))
  assert.equal(present.code, 0, present.stderr)
  assert.match(present.stdout, /1 vendors, offline/)
  await remove(root, { recursive: true })
})

await test('release and standalone scripts wire no-network, source epoch and module selection', async () => {
  const release = await readFile(`${SCRIPTS}/build-release.sh`, { encoding: 'utf8' })
  const standalone = await readFile(`${SCRIPTS}/build-standalone.sh`, { encoding: 'utf8' })
  for (const source of [release, standalone]) {
    assert.match(source, /CARGO_NET_OFFLINE=true/)
    assert.match(source, /vendor\.sh" --verify --offline/)
    assert.match(source, /export SOURCE_DATE_EPOCH=/)
    assert.match(source, /--all-modules/)
    assert.match(source, /--features/)
    assert.match(source, /wayland popup audio bt/)
  }
  assert.match(release, /prune_modules "\$MODULES_DIR" "\$ROOT" "\$JSREX_ROOT" 0/)
  assert.match(release, /rt:web/)
  assert.match(standalone, /stage_modules_from/)
  const entry = await readFile(`${SCRIPTS}/standalone.js`, { encoding: 'utf8' })
  assert.match(entry, /rt:web/)
  assert.match(standalone, /audit-native\.sh/)
  assert.match(standalone, /license-check\.sh/)
  assert.match(standalone, /size-budget\.sh/)
  assert.match(release, /jsrex module skipped/)
  assert.match(standalone, /jsrex module skipped/)
  const help = await sh(['scripts/build-release.sh', '--help'])
  assert.ok(!(help instanceof Error), String(help))
  assert.equal(help.code, 0, help.stderr)
  assert.match(help.stdout, /--features LIST/)
  assert.match(help.stdout, /--no-network/)
})

await test('repro-native helper validates its epoch and builds twice in an isolated copy', async () => {
  const help = await sh(['scripts/repro-native.sh', '--help'])
  assert.ok(!(help instanceof Error), String(help))
  assert.equal(help.code, 0, help.stderr)
  assert.match(help.stdout, /--features LIST/)
  const bad = await sh(['-c', 'SOURCE_DATE_EPOCH=abc sh scripts/repro-native.sh'])
  assert.ok(!(bad instanceof Error), String(bad))
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /SOURCE_DATE_EPOCH must be an integer/)
  const fake = await temp_dir('repro-native')
  const native = `${fake}/native`
  await mkdir(native)
  await writeFile(
    `${native}/Makefile`,
    [
      'all: libdominux-fake.so',
      '',
      'libdominux-fake.so:',
      '\tprintf "%s" "$$SOURCE_DATE_EPOCH" > libdominux-fake.so',
      '',
      'clean:',
      '\trm -f libdominux-fake.so',
      '',
    ].join('\n'),
  )
  const built = await sh(['scripts/repro-native.sh', '--epoch', '1234567890'], {
    env: { NATIVE_DIR: native },
  })
  assert.ok(!(built instanceof Error), String(built))
  assert.equal(built.code, 0, built.stderr)
  assert.match(built.stdout, /repro-native: ok \(SOURCE_DATE_EPOCH=1234567890\)/)
  assert.match(built.stdout, /libdominux-fake\.so/)
  await remove(fake, { recursive: true })
})

await test('release checks script syntax and help without building', async () => {
  for (
    const name of [
      'build-release.sh',
      'build-standalone.sh',
      'repro-native.sh',
      'vendor.sh',
      'audit-native.sh',
      'license-check.sh',
      'size-budget.sh',
    ]
  ) {
    const syntax = await sh(['-n', `scripts/${name}`])
    assert.ok(!(syntax instanceof Error), String(syntax))
    assert.equal(syntax.code, 0, `${name}: ${syntax.stderr}`)
  }
  const standalone = await sh(['scripts/build-standalone.sh', '--help'])
  assert.ok(!(standalone instanceof Error), String(standalone))
  assert.equal(standalone.code, 0, standalone.stderr)
  assert.match(standalone.stdout, /--modules-dir DIR/)
})
