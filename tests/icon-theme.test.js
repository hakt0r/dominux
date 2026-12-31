import { assert, test } from 'test:runner'
import { create_cache } from '../src/icon/cache.js'
import { directory_score, parse_index_theme, sort_directories } from '../src/icon/index-theme.js'
import { create_theme_resolver } from '../src/icon/theme.js'

const hex = (r, g, b) => [r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('')
const xpm = (r, g, b) =>
  `/* XPM */
static char * icon_xpm[] = {
"1 1 1 1",
"a c #${hex(r, g, b)}",
"a"
};`
const symbolic_xpm = () =>
  `/* XPM */
static char * icon_xpm[] = {
"2 1 2 1",
"a c #000000",
"b c None",
"ab"
};`

const make_fs = () => {
  const files = new Map()
  const reads = []
  const put = (path, data, mtime = 100) => files.set(path, { data, mtime })
  const stat = async (path) => {
    const entry = files.get(path)
    if (entry === undefined) return null
    return { isFile: () => true, mtimeMs: entry.mtime }
  }
  const read = async (path) => {
    reads.push(path)
    const entry = files.get(path)
    if (entry === undefined) throw new Error(`ENOENT ${path}`)
    return entry.data
  }
  return { files, reads, put, stat, read }
}

const resolver_of = (fs, extra = {}) =>
  create_theme_resolver({
    home: '/home/u',
    xdg_data_home: '/home/u/.local/share',
    xdg_data_dirs: '/opt/share:/usr/share',
    stat: fs.stat,
    readFile: fs.read,
    ...extra,
  })

const THEME_INDEX = `[Icon Theme]
Name=Test
Directories=16x16/apps,32x32/apps,scalable/apps
ScaledDirectories=16x16@2x/apps

[16x16/apps]
Size=16
Type=Fixed

[32x32/apps]
Size=32
Type=Fixed

[16x16@2x/apps]
Size=16
Scale=2
Type=Fixed

[scalable/apps]
Size=16
Type=Scalable
MinSize=8
MaxSize=512
`

const test_theme = () => {
  const fs = make_fs()
  fs.put('/home/u/.icons/Test/index.theme', THEME_INDEX)
  fs.put('/home/u/.icons/Test/16x16/apps/app.xpm', xpm(255, 0, 0))
  fs.put('/home/u/.icons/Test/32x32/apps/app.xpm', xpm(0, 0, 255))
  fs.put('/home/u/.icons/Test/16x16@2x/apps/app.xpm', xpm(0, 255, 0))
  fs.put('/home/u/.icons/Test/scalable/apps/app.xpm', xpm(255, 255, 0))
  return fs
}

test('index.theme parses metadata, Directories, ScaledDirectories and directory fields', () => {
  const parsed = parse_index_theme(THEME_INDEX)
  assert.equal(parsed.name, 'Test')
  assert.deepEqual(parsed.inherits, [])
  assert.equal(parsed.hidden, false)
  assert.equal(parsed.directories.length, 4)
  const scaled = parsed.directories.find((entry) => entry.name === '16x16@2x/apps')
  assert.equal(scaled.size, 16)
  assert.equal(scaled.scale, 2)
  assert.equal(scaled.type, 'Fixed')
  const scalable = parsed.directories.find((entry) => entry.name === 'scalable/apps')
  assert.equal(scalable.type, 'Scalable')
  assert.equal(scalable.min_size, 8)
  assert.equal(scalable.max_size, 512)
})

test('directory scoring prefers exact physical size and requested scale', () => {
  const dirs = parse_index_theme(THEME_INDEX).directories
  const target = dirs.find((entry) => entry.name === '16x16@2x/apps')
  const unscaled = dirs.find((entry) => entry.name === '32x32/apps')
  assert.ok(directory_score(target, { target: 32, scale: 2 }) < directory_score(unscaled, { target: 32, scale: 2 }))
  assert.equal(sort_directories(dirs, { target: 16, scale: 1 })[0].name, '16x16/apps')
  assert.equal(sort_directories(dirs, { target: 32, scale: 2 })[0].name, '16x16@2x/apps')
  assert.equal(sort_directories(dirs, { target: 48, scale: 1 })[0].name, 'scalable/apps')
})

test('the resolver picks the directory matching target size and display scale', async () => {
  const fs = test_theme()
  const resolver = resolver_of(fs)
  const small = await resolver.resolve('app', { theme: 'Test', target: 16, scale: 1 })
  assert.equal(small.path, '/home/u/.icons/Test/16x16/apps/app.xpm')
  assert.equal(small.format, 'xpm')
  assert.deepEqual([...small.rgba], [255, 0, 0, 255])
  assert.equal(small.symbolic, false)

  const hidpi = await resolver.resolve('app', { theme: 'Test', target: 32, scale: 2 })
  assert.equal(hidpi.path, '/home/u/.icons/Test/16x16@2x/apps/app.xpm')
  assert.deepEqual([...hidpi.rgba], [0, 255, 0, 255])

  const scalable = await resolver.resolve('app', { theme: 'Test', target: 48, scale: 1 })
  assert.equal(scalable.path, '/home/u/.icons/Test/scalable/apps/app.xpm')
  assert.deepEqual([...scalable.rgba], [255, 255, 0, 255])
})

test('inherited themes are searched in order and hicolor is the final fallback', async () => {
  const fs = make_fs()
  fs.put(
    '/home/u/.icons/Child/index.theme',
    `[Icon Theme]
Name=Child
Inherits=Parent,Missing
Directories=16x16/apps

[16x16/apps]
Size=16
Type=Fixed
`,
  )
  fs.put(
    '/home/u/.icons/Parent/index.theme',
    `[Icon Theme]
Name=Parent
Directories=16x16/apps

[16x16/apps]
Size=16
Type=Fixed
`,
  )
  fs.put('/home/u/.icons/Parent/16x16/apps/app.xpm', xpm(1, 2, 3))
  fs.put(
    '/usr/share/icons/hicolor/index.theme',
    `[Icon Theme]
Name=Hicolor
Directories=16x16/apps

[16x16/apps]
Size=16
Type=Fixed
`,
  )
  fs.put('/usr/share/icons/hicolor/16x16/apps/fallback.xpm', xpm(4, 5, 6))
  const resolver = resolver_of(fs)
  const inherited = await resolver.resolve('app', { theme: 'Child', target: 16, scale: 1 })
  assert.equal(inherited.path, '/home/u/.icons/Parent/16x16/apps/app.xpm')
  assert.deepEqual([...inherited.rgba], [1, 2, 3, 255])
  const hicolor = await resolver.resolve('fallback', { theme: 'Child', target: 16, scale: 1 })
  assert.equal(hicolor.path, '/usr/share/icons/hicolor/16x16/apps/fallback.xpm')
  const missing = await resolver.resolve('fallback', { theme: 'DoesNotExist', target: 16, scale: 1 })
  assert.equal(missing.path, '/usr/share/icons/hicolor/16x16/apps/fallback.xpm')
})

test('the default theme is Adwaita and DOMINUX_ICON_THEME overrides it', async () => {
  const fs = make_fs()
  const index = `[Icon Theme]
Name=Theme
Directories=16x16/apps

[16x16/apps]
Size=16
Type=Fixed
`
  fs.put('/usr/share/icons/Adwaita/index.theme', index)
  fs.put('/usr/share/icons/Adwaita/16x16/apps/app.xpm', xpm(1, 1, 1))
  fs.put('/usr/share/icons/Papirus/index.theme', index)
  fs.put('/usr/share/icons/Papirus/16x16/apps/app.xpm', xpm(2, 2, 2))
  const fallback = await resolver_of(fs).resolve('app', { target: 16, scale: 1 })
  assert.equal(fallback.path, '/usr/share/icons/Adwaita/16x16/apps/app.xpm')
  const env_resolver = resolver_of(fs, { env: { DOMINUX_ICON_THEME: 'Papirus' } })
  const custom = await env_resolver.resolve('app', { target: 16, scale: 1 })
  assert.equal(custom.path, '/usr/share/icons/Papirus/16x16/apps/app.xpm')
})

test('releasing the input buffer after decoding leaves the cached icon pixels intact', async () => {
  const fs = test_theme()
  const source = fs.read
  const read = async (path) => {
    const raw = await source(path)
    const bytes = typeof raw === 'string' ? new TextEncoder().encode(raw) : new Uint8Array(raw)
    bytes.release = () => bytes.fill(0xee)
    return bytes
  }
  const resolver = resolver_of(fs, { readFile: read })
  const first = await resolver.resolve('app', { theme: 'Test', target: 16, scale: 1 })
  assert.deepEqual([...first.rgba], [255, 0, 0, 255])
  assert.deepEqual([...first.rgba], [255, 0, 0, 255], 'the input release does not clear the decoded pixels')
  const second = await resolver.resolve('app', { theme: 'Test', target: 16, scale: 1 })
  assert.deepEqual([...second.rgba], [255, 0, 0, 255])
})

test('IconThemePath is searched before home and XDG and supports colon lists', async () => {
  const fs = test_theme()
  fs.put('/custom/one/app.xpm', xpm(9, 9, 9), 100)
  fs.put('/custom/two/app.xpm', xpm(8, 8, 8), 100)
  const resolver = resolver_of(fs)
  const from_path = await resolver.resolve('app', {
    theme: 'Test',
    target: 16,
    scale: 1,
    themePath: '/missing:/custom/one:/custom/two',
  })
  assert.equal(from_path.path, '/custom/one/app.xpm')
  assert.deepEqual([...from_path.rgba], [9, 9, 9, 255])
  const second = await resolver.resolve('app', {
    theme: 'Test',
    target: 16,
    scale: 1,
    themePath: '/missing:/custom/two',
  })
  assert.equal(second.path, '/custom/two/app.xpm')
})

test('only a symbolic file exists: it is loaded and tinted with the requested color', async () => {
  const fs = make_fs()
  fs.put('/home/u/.icons/Test/index.theme', THEME_INDEX)
  fs.put('/home/u/.icons/Test/16x16/apps/app-symbolic.xpm', symbolic_xpm())
  const resolver = resolver_of(fs)
  const tinted = await resolver.resolve('app', { theme: 'Test', target: 16, scale: 1, color: '#ff0000' })
  assert.equal(tinted.symbolic, true)
  assert.equal(tinted.width, 2)
  assert.deepEqual([...tinted.rgba.slice(0, 4)], [255, 0, 0, 255])
  assert.deepEqual([...tinted.rgba.slice(4, 8)], [255, 0, 0, 0])
  const named = await resolver.resolve('app-symbolic', { theme: 'Test', target: 16, scale: 1, color: [0, 255, 0] })
  assert.equal(named.symbolic, true)
  assert.deepEqual([...named.rgba.slice(0, 4)], [0, 255, 0, 255])
})

test('absolute icon paths load directly and symbolic paths are tinted', async () => {
  const fs = make_fs()
  fs.put('/abs/icon.xpm', xpm(7, 8, 9))
  fs.put('/abs/icon-symbolic.xpm', symbolic_xpm())
  const resolver = resolver_of(fs)
  const direct = await resolver.resolve('/abs/icon.xpm', { target: 16, scale: 1 })
  assert.equal(direct.path, '/abs/icon.xpm')
  assert.equal(direct.symbolic, false)
  assert.deepEqual([...direct.rgba], [7, 8, 9, 255])
  const symbolic = await resolver.resolve('/abs/icon-symbolic.xpm', { target: 16, scale: 1, color: '#123456' })
  assert.equal(symbolic.symbolic, true)
  assert.deepEqual([...symbolic.rgba.slice(0, 4)], [0x12, 0x34, 0x56, 255])
})

test('the cache coalesces concurrent lookups and invalidates on mtime', async () => {
  const fs = test_theme()
  let icon_reads = 0
  let delay = 5
  const read = async (path) => {
    if (path.endsWith('/16x16/apps/app.xpm')) {
      icon_reads += 1
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    }
    return fs.read(path)
  }
  const resolver = resolver_of(fs, { readFile: read })
  const [first, second] = await Promise.all([
    resolver.resolve('app', { theme: 'Test', target: 16, scale: 1 }),
    resolver.resolve('app', { theme: 'Test', target: 16, scale: 1 }),
  ])
  assert.equal(icon_reads, 1)
  assert.equal(first.path, second.path)

  delay = 0
  fs.put('/home/u/.icons/Test/16x16/apps/app.xpm', xpm(12, 34, 56), 200)
  const updated = await resolver.resolve('app', { theme: 'Test', target: 16, scale: 1 })
  assert.equal(icon_reads, 2)
  assert.deepEqual([...updated.rgba], [12, 34, 56, 255])
})

test('the resolver uses an injected bounded cache and clock', async () => {
  const fs = test_theme()
  let now = 1000
  let icon_reads = 0
  const cache = create_cache({ capacity: 2, ttl_ms: 30, now: () => now })
  const read = async (path) => {
    if (path.endsWith('/16x16/apps/app.xpm')) icon_reads += 1
    return fs.read(path)
  }
  const resolver = resolver_of(fs, { readFile: read, cache })
  await resolver.resolve('app', { theme: 'Test', target: 16, scale: 1 })
  await resolver.resolve('app', { theme: 'Test', target: 16, scale: 1 })
  assert.equal(icon_reads, 1)
  now = 1040
  await resolver.resolve('app', { theme: 'Test', target: 16, scale: 1 })
  assert.equal(icon_reads, 2)
  await resolver.resolve('missing', { theme: 'Test', target: 16, scale: 1 })
  assert.ok(resolver.cache.size <= 2)
  resolver.clear()
  assert.equal(resolver.cache.size, 0)
})
