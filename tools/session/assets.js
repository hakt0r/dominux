// assets — probe PATH, the bundle drop-in directory, the runtime sockets and
// the theme, and materialise the generated wallpaper.

import { readDir, readFile, writeFile, mkdir, stat } from 'rt:io'
import { wallpaper_ppm } from './wallpaper.js'

const the_error = (error) => error
const the_null = () => null
const as_empty = () => []

export const theme_source = (share) => `${share}/contrib/theme`
export const theme_dir = (config_dir) => `${config_dir}/theme`
const bundle_root = (share) => `${share}/contrib/bundle`
const wallpaper_root = (share) => `${share}/contrib/wallpaper`
const WALLPAPER_NAMES = Object.freeze(['dominux.jpg', 'dominux.png', 'wallpaper.jpg', 'wallpaper.png'])

const exists = (path) => Promise.resolve().then(() => stat(path)).then(() => true, () => false)
const name_of = (entry) => (typeof entry === 'string' ? entry : entry.name)
const path_of = (dir, entry) => (typeof entry === 'string' ? `${dir}/${entry}` : entry.path ?? `${dir}/${entry.name}`)
const is_directory = (path) => Promise.resolve().then(() => stat(path)).then((info) => info.is_dir === true, () => false)
const list_dir = (path) => Promise.resolve().then(() => readDir(path)).catch(as_empty)

const same_bytes = (left, right) => left.length === right.length && left.every((value, index) => value === right[index])

const sync_generated = async (from, to, baseline) => {
  const bytes = await readFile(from).catch(the_null)
  if (bytes === null) return
  const current = await readFile(to).catch(the_null)
  const previous = await readFile(baseline).catch(the_null)
  const untouched = current === null || (previous !== null && same_bytes(current, previous))
  if (untouched) {
    await writeFile(to, bytes)
    await writeFile(baseline, bytes)
  } else if (previous === null) {
    await writeFile(`${to}.bak`, current)
    await writeFile(to, bytes)
    await writeFile(baseline, bytes)
  }
}

const sync_file = async (from, to) => {
  const bytes = await readFile(from).catch(the_null)
  if (bytes === null) return
  const current = await readFile(to).catch(the_error)
  if (!(current instanceof Error) && same_bytes(current, bytes)) return
  await writeFile(to, bytes)
}

export const ensure_theme = async (source, target) => {
  await mkdir(target)
  const baseline = `${target}/.default`
  await mkdir(baseline)
  const entries = await list_dir(source)
  for (const entry of entries) {
    const path = path_of(source, entry)
    if (await is_directory(path)) continue
    const name = name_of(entry)
    await sync_generated(path, `${target}/${name}`, `${baseline}/${name}`)
  }
}

export const path_binaries = async (path_value) => {
  const names = new Set()
  const dirs = String(path_value ?? '').split(':').filter(Boolean)
  for (const dir of dirs) {
    const entries = await list_dir(dir)
    for (const entry of entries) names.add(name_of(entry))
  }
  return names
}

export const present_paths = async (paths) => {
  const found = new Set()
  for (const path of paths) if (await exists(path)) found.add(path)
  return found
}

export const bundle_binaries = async (share, ids) => {
  const root = bundle_root(share)
  const map = {}
  for (const id of ids) {
    const dir = `${root}/${id}`
    const entries = await list_dir(dir)
    for (const entry of entries) {
      const path = path_of(dir, entry)
      if (await is_directory(path)) continue
      map[`${id}/${name_of(entry)}`] = path
    }
  }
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

export const wallpaper_file = async (cache_dir, share) => {
  const bundled = await bundled_wallpaper(share)
  return bundled === null ? `${cache_dir}/wallpaper.ppm` : `${cache_dir}/${bundled.split('/').pop()}`
}

export const ensure_wallpaper = async (cache_dir, share) => {
  await mkdir(cache_dir)
  const bundled = await bundled_wallpaper(share)
  if (bundled !== null) {
    const target = `${cache_dir}/${bundled.split('/').pop()}`
    await sync_file(bundled, target)
    return target
  }
  const path = `${cache_dir}/wallpaper.ppm`
  const bytes = wallpaper_ppm()
  const current = await readFile(path).catch(the_error)
  if (!(current instanceof Error) && current.length === bytes.length) return path
  await writeFile(path, bytes)
  return path
}
