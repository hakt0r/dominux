import { mkdir, readDir, readFile, stat, writeFile } from 'rt:io'
import { as_empty_array, as_false, as_true, the_error, the_null } from '../../src/async.js'
export const theme_source = (share) => `${share}/contrib/theme`
export const theme_dir = (config_dir) => `${config_dir}/theme`
const bundle_root = (share) => `${share}/contrib/bundle`
const wallpaper_root = (share) => `${share}/contrib/wallpaper`
const WALLPAPER_NAMES = Object.freeze(['dominux.jpg', 'dominux.png', 'wallpaper.jpg', 'wallpaper.png'])
const exists = (path) => Promise.resolve().then(() => stat(path)).then(as_true, as_false)
const name_of = (entry) => (typeof entry === 'string' ? entry : entry.name)
const path_of = (dir, entry) => (typeof entry === 'string' ? `${dir}/${entry}` : entry.path ?? `${dir}/${entry.name}`)
const is_directory = (path) => Promise.resolve().then(() => stat(path)).then((info) => info.is_dir === true, as_false)
const list_dir = (path) => Promise.resolve().then(() => readDir(path)).catch(as_empty_array)
export const same_bytes = (left, right) =>
  left.length === right.length && left.every((value, index) => value === right[index])
const write_baseline = async (to, baseline, bytes) => {
  await writeFile(to, bytes)
  await writeFile(baseline, bytes)
}
const sync_generated = async (from, to, baseline) => {
  const bytes = await readFile(from).catch(the_null)
  if (bytes === null) return
  const current = await readFile(to).catch(the_null)
  const previous = await readFile(baseline).catch(the_null)
  if (current === null || (previous !== null && same_bytes(current, previous))) {
    return write_baseline(to, baseline, bytes)
  }
  if (previous !== null) return
  await writeFile(`${to}.bak`, current)
  await write_baseline(to, baseline, bytes)
}
const sync_file = async (from, to) => {
  const bytes = await readFile(from).catch(the_null)
  if (bytes === null) return
  const current = await readFile(to).catch(the_error)
  if (!(current instanceof Error) && same_bytes(current, bytes)) return
  await writeFile(to, bytes)
}
export const THEME_FILES = Object.freeze(['Xresources', 'alacritty.toml', 'kitty.conf', 'rofi.rasi', 'README.md'])
const sync_theme_file = (source, target, baseline, name) =>
  sync_generated(`${source}/${name}`, `${target}/${name}`, `${baseline}/${name}`)
export const ensure_theme = async (source, target) => {
  const baseline = `${target}/.default`
  await mkdir(target)
  await mkdir(baseline)
  for (const name of THEME_FILES) await sync_theme_file(source, target, baseline, name)
}
export const path_binaries = async (path_value) => {
  const names = new Set()
  const dirs = String(path_value ?? '').split(':').filter(Boolean)
  for (const dir of dirs) {
    for (const entry of await list_dir(dir)) names.add(name_of(entry))
  }
  return names
}
export const present_paths = async (paths) => {
  const found = new Set()
  for (const path of paths) if (await exists(path)) found.add(path)
  return found
}
const add_bundle_dir = async (root, id, map) => {
  const dir = `${root}/${id}`
  for (const entry of await list_dir(dir)) {
    const path = path_of(dir, entry)
    if (await is_directory(path)) continue
    map[`${id}/${name_of(entry)}`] = path
  }
}
export const bundle_binaries = async (share, ids) => {
  const root = bundle_root(share)
  const map = {}
  for (const id of ids) await add_bundle_dir(root, id, map)
  return map
}
export const present_sockets = async (runtime, relatives) => {
  const found = new Set()
  for (const relative of relatives) {
    if (await exists(`${runtime}/${relative}`)) found.add(relative)
  }
  return found
}
const bundled_wallpaper = async (share) => {
  const root = wallpaper_root(share)
  for (const name of WALLPAPER_NAMES) {
    const path = `${root}/${name}`
    if (await exists(path)) return path
  }
  return null
}
const cache_of = (cache_dir, bundled) => `${cache_dir}/${bundled.split('/').pop()}`
export const wallpaper_file = async (cache_dir, share) => {
  const bundled = await bundled_wallpaper(share)
  return bundled === null ? null : cache_of(cache_dir, bundled)
}
export const ensure_wallpaper = async (cache_dir, share) => {
  const bundled = await bundled_wallpaper(share)
  if (bundled === null) return null
  await mkdir(cache_dir)
  const target = cache_of(cache_dir, bundled)
  await sync_file(bundled, target)
  return target
}
