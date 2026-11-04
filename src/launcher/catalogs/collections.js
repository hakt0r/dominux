// collections — named sets of paths or a saved query, read from
// ~/.config/dominux/collections.json. The launcher exposes them as objects;
// resolving the paths and running the query belongs to the UI stream.

import { env, readFile, stat } from 'rt:io'
import { config_dir } from '../config.js'
import { create_object } from '../model.js'
import { basename } from './files.js'

const the_null = () => null

export const collections_path = (read_env = env) => `${config_dir(read_env)}/collections.json`

const list_of = (value) =>
  Array.isArray(value) ? value.map((entry) => String(entry ?? '')).filter((entry) => entry !== '') : []

const entry_of = (raw) => {
  if (raw === null || typeof raw !== 'object') return null
  const id = String(raw.id ?? raw.label ?? '').trim()
  if (id === '') return null
  return Object.freeze({
    id,
    label: String(raw.label ?? id).trim() || id,
    icon: String(raw.icon ?? '').trim(),
    keywords: Object.freeze(list_of(raw.keywords)),
    paths: Object.freeze(list_of(raw.paths)),
    query: String(raw.query ?? '').trim(),
  })
}

export const parse_collections = (text) => {
  let raw = null
  try {
    raw = JSON.parse(String(text ?? ''))
  } catch {
    return []
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.collections) ? raw.collections : []
  return list.map(entry_of).filter((entry) => entry !== null)
}

export const collection_object = (collection) => {
  const members = collection.paths.map(basename)
  return create_object({
    id: `collection:${collection.id}`,
    type: 'collection',
    label: collection.label,
    detail: collection.query === '' ? `${collection.paths.length} paths` : collection.query,
    icon: collection.icon,
    keywords: [...collection.keywords, ...members],
    source: 'collections',
    payload: Object.freeze({ paths: collection.paths, query: collection.query === '' ? null : collection.query }),
  })
}

export const scan_collections = async ({ path = collections_path(), read = readFile } = {}) => {
  const text = await read(path, { encoding: 'utf8' }).catch(the_null)
  return text === null ? [] : parse_collections(text).map(collection_object).filter((object) => object !== null)
}

export const collection_targets = async (collection, { inspect = stat } = {}) => {
  const paths = collection?.payload?.paths ?? collection?.paths ?? []
  const kept = []
  for (const path of list_of(paths)) {
    const info = await inspect(path).catch(the_null)
    if (info !== null) kept.push(path)
  }
  return Object.freeze(kept)
}
