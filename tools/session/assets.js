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

const exists = (path) => Promise.resolve().then(() => stat(path)).then(() => true, () => false)
const name_of = (entry) => (typeof entry === 'string' ? entry : entry.name)
const path_of = (dir, entry) => (typeof entry === 'string' ? `${dir}/${entry}` : entry.path ?? `${dir}/${entry.name}`)
const is_directory = (path) => Promise.resolve().then(() => stat(path)).then((info) => info.is_dir === true, () => false)
const list_dir = (path) => Promise.resolve().then(() => readDir(path)).catch(as_empty)

const copy_if_missing = async (from, to) => {
  if (await exists(to)) return
  const bytes = await readFile(from).catch(the_null)
  if (bytes === null) return
  await writeFile(to, bytes)
}

export const ensure_theme = async (source, target) => {
  await mkdir(target)
  const entries = await list_dir(source)
  for (const entry of entries) {
    const path = path_of(source, entry)
    if (await is_directory(path)) continue
    await copy_if_missing(path, `${target}/${name_of(entry)}`)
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

export const ensure_wallpaper = async (cache_dir) => {
  const path = `${cache_dir}/wallpaper.ppm`
  await mkdir(cache_dir)
  const bytes = wallpaper_ppm()
  const current = await readFile(path).catch(the_error)
  if (!(current instanceof Error) && current.length === bytes.length) return path
  await writeFile(path, bytes)
  return path
}
