import {
  BUNDLE_ROOT,
  exe_path,
  find_native,
  find_native_in,
  installed_lib_dir,
  is_compiled,
  lib_dir,
  list_of,
  NATIVE_LIBS,
  POPUP_LIB,
  root_of_share,
  SOURCE_SHARE,
  stat_of,
  WAYLAND_LIB,
} from '../layout.js'
import { sha256_file } from '../manifest.js'
import { run_text } from '../exec.js'
import { attempt, the_error } from '../../../src/async.js'
import {
  command,
  exists,
  first_text,
  is_dev_checkout,
  list_names,
  native_root_of,
  read_json_file,
  row,
} from './common.js'
const library_issues = async (path) => {
  const result = await command(['ldd', path])
  if (result === null || result instanceof Error || !result.success) return 'ldd failed'
  const text = String(result.stdout ?? '')
  return text.includes('not found')
    ? text.split('\n').find((line) => line.includes('not found')) ?? 'unresolved library'
    : null
}
const library_problems = async (dir) => {
  const exe = await exe_path(), problems = [], checked = []
  const exe_problem = await library_issues(exe)
  if (exe_problem !== null) problems.push(`${exe}: ${exe_problem}`)
  if (dir === null) return { exe, problems, checked }
  for (const library of NATIVE_LIBS) {
    const path = await find_native_in(dir, library.name)
    if (path === null) continue
    checked.push(path)
    const problem = await library_issues(path)
    if (problem !== null) problems.push(`${path}: ${problem}`)
  }
  return { exe, problems, checked }
}
export const libraries = async () => {
  const dir = await installed_lib_dir(), { exe, problems, checked } = await library_problems(dir)
  const detail = problems.join('; ') ||
    (checked.length === 0 ? `${exe} resolved` : `${exe} and ${checked.length} native libraries resolved`)
  return row('libraries', problems.length === 0, detail, 'install the missing shared libraries or rebuild native/')
}
const native_lib_target = async (dir, share) =>
  dir ?? await installed_lib_dir() ?? (is_compiled() ? await lib_dir() : null) ?? `${share}/native`
const library_issue = async (target, library) => {
  const path = await find_native_in(target, library.name)
  if (path === null) return 'missing'
  if (library.sha256 === null || library.sha256 === undefined) return null
  const actual = await sha256_file(path).catch(the_error)
  if (actual instanceof Error) return 'unreadable'
  return actual === String(library.sha256).toLowerCase() ? null : 'hash mismatch'
}
const native_lib_state = async (target, libraries) => {
  const issues = [], degraded = []
  let present = 0
  for (const library of libraries) {
    const reason = await library_issue(target, library)
    if (reason === null) {
      present += 1
      continue
    }
    if (library.required === false) degraded.push(`${library.name} ${reason}`)
    else issues.push(`${reason} ${library.name}`)
    if (reason !== 'missing') present += 1
  }
  return { issues, degraded, present }
}
const native_lib_detail = (issues, degraded, present, total) => {
  const parts = [
    ...(issues.length > 0 ? [issues.join('; ')] : []),
    ...(degraded.length > 0 ? [`degraded: ${degraded.join(', ')}`] : []),
  ]
  return parts.length > 0 ? parts.join('; ') : `${present}/${total} native libraries present`
}
export const native_libs_check = async ({ dir = null, share = SOURCE_SHARE, libraries = NATIVE_LIBS } = {}) => {
  const target = await native_lib_target(dir, share)
  const { issues, degraded, present } = await native_lib_state(target, libraries)
  const detail = native_lib_detail(issues, degraded, present, libraries.length)
  const hint = issues.length === 0 ? null : 'run `make -C native` or reinstall dominux'
  return row('native-libs', issues.length === 0, detail, hint)
}
const module_entries = (text) => {
  const entries = []
  let build = null
  for (const line of String(text).split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields[0] === 'build' && fields.length >= 2) build = fields[1]
    else if (fields[0].startsWith('rt:') && fields.length >= 2) {
      entries.push({ name: fields[1], sha256: fields[2] ?? null })
    }
  }
  return { build, entries }
}
const manifest_candidates = (root, share) => [
  ...new Set([
    ...(root === null || root === undefined || root === '' ? [] : [`${root}/bin/modules/modules.manifest`]),
    ...(share === null || share === undefined || share === ''
      ? []
      : [`${root_of_share(share)}/bin/modules/modules.manifest`, `${share}/modules/modules.manifest`]),
  ]),
]
const module_entry_issue = async (base, entry) => {
  const path = `${base}/${entry.name}`
  if (await stat_of(path) instanceof Error) return `missing ${entry.name}`
  if (entry.sha256 === null || entry.sha256 === '') return null
  const actual = await sha256_file(path).catch(the_error)
  if (actual instanceof Error) return `unreadable ${entry.name}`
  return actual === String(entry.sha256).toLowerCase() ? null : `hash mismatch ${entry.name}`
}
const module_issues = async (base, entries) => {
  const issues = []
  for (const entry of entries) {
    const issue = await module_entry_issue(base, entry)
    if (issue !== null) issues.push(issue)
  }
  return issues
}
const modules_row = async (candidates, share) => {
  const found = await first_text(candidates)
  if (found !== null) {
    const { build, entries } = module_entries(found.text)
    const base = String(found.path).replace(/\/[^/]*$/, '')
    const issues = await module_issues(base, entries)
    if (issues.length > 0) return row('modules', false, issues.join('; '), 'restage modules with scripts/modules.sh')
    return row('modules', true, `${entries.length} modules${build === null ? '' : ` (build ${build})`}`)
  }
  if (is_dev_checkout(share) || is_compiled()) return row('modules', true, 'no modules staged')
  return row('modules', false, 'modules.manifest missing', 'stage modules with scripts/modules.sh')
}
export const modules_check = async ({ root = null, share = SOURCE_SHARE, dir = null } = {}) => {
  const candidates = dir === null || dir === undefined ? manifest_candidates(root, share) : [`${dir}/modules.manifest`]
  return modules_row(candidates, share)
}
const third_party_candidates = (root, share, path) =>
  path !== null && path !== undefined ? [path] : [
    ...new Set([
      ...(root === null || root === undefined || root === '' ? [] : [`${root}/THIRD_PARTY_NOTICES.md`]),
      `${root_of_share(share)}/THIRD_PARTY_NOTICES.md`,
      `${share}/THIRD_PARTY_NOTICES.md`,
      ...(is_compiled() ? [`${BUNDLE_ROOT}/THIRD_PARTY_NOTICES.md`] : []),
    ]),
  ]
const third_party_row = (found, libraries) => {
  const missing = libraries.filter((library) => !found.includes(library.name)).map((library) => library.name)
  if (missing.length > 0) {
    return row(
      'third-party',
      false,
      `notices missing: ${missing.join(', ')}`,
      'add the missing libraries to THIRD_PARTY_NOTICES.md',
    )
  }
  const licensed = libraries.filter((library) => typeof library.license === 'string' && library.license !== '')
  const missing_license = licensed.filter((library) => !found.includes(library.license))
    .map((library) => library.name)
  if (missing_license.length > 0) {
    return row(
      'third-party',
      false,
      `licenses missing: ${missing_license.join(', ')}`,
      'add the licenses to THIRD_PARTY_NOTICES.md',
    )
  }
  return row('third-party', true, `${libraries.length}/${libraries.length} libraries covered`)
}
export const third_party_check = async (
  { root = null, share = SOURCE_SHARE, path = null, libraries = NATIVE_LIBS } = {},
) => {
  const found = await first_text(third_party_candidates(root, share, path))
  if (found === null) {
    return row(
      'third-party',
      false,
      'THIRD_PARTY_NOTICES.md missing',
      'add THIRD_PARTY_NOTICES.md covering native libraries',
    )
  }
  return third_party_row(found.text, libraries)
}
export const optional_deps_check = async ({ dir = null, sys_libs = null, share = SOURCE_SHARE } = {}) => {
  const listing = sys_libs === null || sys_libs === undefined ? (await run_text(['ldconfig', '-p'])) ?? '' : null
  const has_system = (
    name,
  ) => (Array.isArray(sys_libs)
    ? sys_libs.some((entry) => String(entry).includes(name))
    : listing !== null && listing.includes(name))
  const present = async (name) => {
    if (dir !== null && dir !== undefined) return (await find_native_in(dir, name)) !== null
    return share === SOURCE_SHARE
      ? (await find_native(name)) !== null
      : (await find_native_in(`${share}/native`, name)) !== null
  }
  const label = (name, value) => `${name}:${value ? 'present' : 'degraded'}`
  return row(
    'optional-deps',
    true,
    [
      label('wayland', await present(WAYLAND_LIB) || has_system('libwayland-server.so.0')),
      label('popup', await present(POPUP_LIB)),
      label('pipewire', has_system('libpipewire-0.3.so.0') || has_system('libpipewire-0.3.so')),
      label('xkbcommon', has_system('libxkbcommon.so.0') || has_system('libxkbcommon.so')),
    ].join(' '),
  )
}
const vendor_file_issues = async (base, name) => {
  const issues = []
  for (const file of ['LICENSE', 'SOURCE']) {
    if (!await exists(`${base}/${name}/${file}`)) issues.push(`${name} ${file} missing`)
  }
  return issues
}
const vendor_entry_issues = async (base, vendors, name) => {
  const entry = vendors.find((item) => item?.name === name)
  if (entry === undefined) return [`missing ${name}`]
  const issues = entry.linkage === 'static' ? [] : [`${name} linkage ${entry.linkage ?? '?'}`]
  return [...issues, ...await vendor_file_issues(base, name)]
}
const needed_libraries = async (wl, run) => {
  if (wl === null) return null
  const result = await attempt(() => run(['readelf', '-d', wl]))
  if (result instanceof Error || result === null || result.success !== true) return null
  return String(result.stdout ?? '').split('\n').filter((line) => line.includes('(NEEDED)'))
    .map((line) => /\[([^\]]+)\]/.exec(line)?.[1]).filter(Boolean)
}
const vendor_needed_issues = (needed) =>
  (needed ?? []).filter((library) => /libwayland-server|libffi/.test(library))
    .map((library) => `${WAYLAND_LIB} still needs ${library}`)
const vendor_detail = (issues, needed) => {
  if (issues.length > 0) return issues.join('; ')
  return `wayland+libffi static (MIT)${needed === null ? '' : `; ${WAYLAND_LIB} NEEDED ${needed.join(',')}`}`
}
export const vendor_rung_check = async ({ dir = null, vendor_dir = null, manifest = null, run = command } = {}) => {
  const root = await native_root_of({ dir })
  const base = vendor_dir ?? `${root}/vendor`
  const path = manifest ?? `${base}/manifest.json`
  const loaded = await read_json_file(path)
  if (loaded.ok && loaded.missing) return row('vendor-rung', true, 'no vendor manifest (source tree only)')
  if (!loaded.ok) {
    return row('vendor-rung', false, `invalid ${path}: ${loaded.error}`, 'fix native/vendor/manifest.json')
  }
  const vendors = Array.isArray(loaded.value?.vendors) ? loaded.value.vendors : []
  const issues = (await Promise.all(['wayland', 'libffi'].map((name) => vendor_entry_issues(base, vendors, name))))
    .flat()
  const wl = await find_native_in(root, WAYLAND_LIB) ?? (dir === null ? await find_native(WAYLAND_LIB) : null)
  const needed = await needed_libraries(wl, run)
  issues.push(...vendor_needed_issues(needed))
  const ok = issues.length === 0
  return row(
    'vendor-rung',
    ok,
    vendor_detail(issues, needed),
    ok ? null : 'vendor libwayland-server/libffi statically in libdominux-wl.so.1',
  )
}
const native_size_cap = (value, name) => Number(value?.libraries?.[name] ?? value?.default_feature_bytes) || 0
const native_sizes_found = async (root, dir, libraries, loaded) => {
  const found = []
  for (const library of libraries) {
    const file = await find_native_in(root, library.name) ?? (dir === null ? await find_native(library.name) : null)
    if (file === null) continue
    const info = await stat_of(file)
    if (info instanceof Error) continue
    found.push({ name: library.name, size: Number(info.size) || 0, cap: native_size_cap(loaded.value, library.name) })
  }
  return found
}
const vendor_static_issues = async (root, vendor_cap) => {
  if (vendor_cap <= 0) return []
  const entries = await list_of(`${root}/build`), issues = []
  for (const name of list_names(entries)) {
    if (!name.endsWith('.a')) continue
    const info = await stat_of(`${root}/build/${name}`)
    if (info instanceof Error) continue
    const size = Number(info.size) || 0
    if (size > vendor_cap) issues.push(`${name} ${size} > vendor ${vendor_cap}`)
  }
  return issues
}
const native_sizes_issues = async (loaded, found, root, dir) => {
  const issues = found.filter((entry) => entry.cap <= 0 || entry.size > entry.cap)
    .map((entry) => `${entry.name} ${entry.size} > ${entry.cap > 0 ? entry.cap : 'no'} cap`)
  const total = found.reduce((sum, entry) => sum + entry.size, 0)
  const total_cap = Number(loaded.value?.total_native_bytes) || 0
  if (total_cap > 0 && total > total_cap) issues.push(`total ${total} > ${total_cap}`)
  if (dir === null) {
    const vendor_cap = Number(loaded.value?.vendor_static_bytes) || 0
    issues.push(...await vendor_static_issues(root, vendor_cap))
  }
  return { issues, total }
}
const native_sizes_detail = (ok, found, total, issues) => {
  if (found.length === 0) return 'no native libraries built'
  return ok ? `${found.length} libraries within budget (${total} bytes)` : issues.join('; ')
}
export const native_sizes_check = async ({ dir = null, budget = null, libraries = NATIVE_LIBS } = {}) => {
  const root = await native_root_of({ dir })
  const path = budget ?? `${root}/budget.json`
  const loaded = await read_json_file(path)
  if (loaded.ok && loaded.missing) return row('native-sizes', true, 'no size budget staged')
  if (!loaded.ok) return row('native-sizes', false, `invalid ${path}: ${loaded.error}`, 'fix native/budget.json')
  const found = await native_sizes_found(root, dir, libraries, loaded)
  const { issues, total } = await native_sizes_issues(loaded, found, root, dir)
  const ok = issues.length === 0
  return row(
    'native-sizes',
    ok,
    native_sizes_detail(ok, found, total, issues),
    ok ? null : 'reduce native size or update native/budget.json',
  )
}
