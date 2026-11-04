// files — the XDG folders, $HOME, /, and a bounded recursive scan of the media
// and document folders. Objects are `folder` or `file`; the payload carries the
// path, MIME type, size and the coarse media kind the verbs branch on.

import { env, stat } from 'rt:io'
import { create_object } from '../model.js'
import { read_user_dirs, walk_roots } from './walk.js'

const MIME = Object.freeze({
  mp4: 'video/mp4', m4v: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', mov: 'video/quicktime',
  avi: 'video/x-msvideo', mpeg: 'video/mpeg', mpg: 'video/mpeg', ogv: 'video/ogg', flv: 'video/x-flv', wmv: 'video/x-ms-wmv',
  mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4',
  aac: 'audio/aac', opus: 'audio/opus', wma: 'audio/x-ms-wma', aiff: 'audio/aiff', alac: 'audio/mp4',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff', avif: 'image/avif', heic: 'image/heic', ico: 'image/x-icon',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', org: 'text/plain',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text', rtf: 'application/rtf', epub: 'application/epub+zip',
  csv: 'text/csv', xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ods: 'application/vnd.oasis.opendocument.spreadsheet', ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odp: 'application/vnd.oasis.opendocument.presentation',
  zip: 'application/zip', tar: 'application/x-tar', gz: 'application/gzip', tgz: 'application/gzip',
  bz2: 'application/x-bzip2', xz: 'application/x-xz', zst: 'application/zstd', zstd: 'application/zstd',
  '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar', lz4: 'application/x-lz4',
})

const MEDIA = Object.freeze({
  mp4: 'video', m4v: 'video', mkv: 'video', webm: 'video', mov: 'video', avi: 'video', mpeg: 'video', mpg: 'video',
  ogv: 'video', flv: 'video', wmv: 'video',
  mp3: 'audio', flac: 'audio', ogg: 'audio', oga: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', opus: 'audio',
  wma: 'audio', aiff: 'audio', alac: 'audio',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', svg: 'image', tif: 'image',
  tiff: 'image', avif: 'image', heic: 'image', ico: 'image',
  pdf: 'document', txt: 'document', md: 'document', markdown: 'document', org: 'document', doc: 'document',
  docx: 'document', odt: 'document', rtf: 'document', epub: 'document', csv: 'document', xls: 'document',
  xlsx: 'document', ods: 'document', ppt: 'document', pptx: 'document', odp: 'document',
  zip: 'archive', tar: 'archive', gz: 'archive', tgz: 'archive', bz2: 'archive', xz: 'archive', zst: 'archive',
  zstd: 'archive', '7z': 'archive', rar: 'archive', lz4: 'archive',
})

const MEDIA_KINDS = new Set(['video', 'audio', 'image'])
const KIND_WORDS = Object.freeze({
  video: ['video', 'videos'],
  audio: ['audio', 'music', 'sound'],
  image: ['image', 'images', 'picture', 'pictures', 'photo'],
})

const the_null = () => null
const as_stat = (path) => stat(path).catch(the_null)

export const basename = (path) => {
  const text = String(path ?? '').replace(/\/+$/, '')
  const cut = text.lastIndexOf('/')
  return cut === -1 ? text : text.slice(cut + 1)
}

const extension_of = (path) => {
  const name = basename(path).toLowerCase()
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1)
}

const media_of_mime = (mime) => {
  const prefix = String(mime ?? '').split('/')[0]
  if (prefix === 'video' || prefix === 'audio' || prefix === 'image') return prefix
  return 'other'
}

export const classify = (path, mime = '') => {
  const ext = extension_of(path)
  const known = MIME[ext] ?? ''
  const kind = MEDIA[ext] ?? media_of_mime(known || mime)
  return Object.freeze({ ext, mime: known || mime || 'application/octet-stream', media: kind })
}

const root_of = (path) => Object.freeze({ path, label: basename(path) || '/' })

const entry_roots = async ({ home = '/', userDirs = [], inspect = as_stat, existing = true } = {}) => {
  const roots = [root_of(home), root_of('/')]
  for (const dir of userDirs) {
    if (roots.some((root) => root.path === dir)) continue
    const info = existing ? await inspect(dir).catch(the_null) : { is_dir: true }
    if (info?.is_dir === true) roots.push(root_of(dir))
  }
  return roots
}

const dirs_for = ({ home, userDirs, path, read }) =>
  Array.isArray(userDirs) ? Promise.resolve(userDirs.map(String)) : read_user_dirs({ path, read, home })

export const catalog_walk = async (config = {}, deps = {}) => {
  const knobs = config?.files ?? {}
  const home = deps.home ?? env('HOME') ?? '/'
  const userDirs = await dirs_for({ ...deps, home })
  const roots = await entry_roots({ home, userDirs, inspect: deps.inspect, existing: deps.existing })
  const declared = Array.isArray(config.mediaDirs) && config.mediaDirs.length > 0 ? config.mediaDirs : userDirs
  const scanDirs = Array.isArray(deps.scanDirs) ? deps.scanDirs : declared
  const entries = await walk_roots({
    roots: scanDirs,
    depth: knobs.depth,
    limit: knobs.limit,
    list: deps.list,
    inspect: deps.inspect,
    yieldEvery: deps.yieldEvery,
  })
  return { roots, entries }
}

const walk_of = async (config, deps) =>
  typeof deps.walk === 'function' ? deps.walk() : catalog_walk(config, deps)

const folder_object = (root) =>
  create_object({
    id: `folder:${root.path}`,
    type: 'folder',
    label: root.label,
    detail: root.path,
    keywords: ['folder'],
    source: 'files',
    payload: Object.freeze({ path: root.path, mime: 'inode/directory', size: 0, media: 'other' }),
  })

// A media file is a `media` object wherever it is found, so the files walk and
// the media walk agree on one id and one record instead of listing it twice.
const file_object = (entry) => {
  const folder = entry.kind === 'dir'
  const classified = folder ? { mime: 'inode/directory', media: 'other' } : classify(entry.path)
  const type = folder ? 'folder' : MEDIA_KINDS.has(classified.media) ? 'media' : 'file'
  return create_object({
    id: `${type}:${entry.path}`,
    type,
    label: entry.name,
    detail: entry.path,
    keywords: [classified.media, ...(KIND_WORDS[classified.media] ?? [])],
    source: 'files',
    payload: Object.freeze({ path: entry.path, mime: classified.mime, size: Number(entry.size) || 0, media: classified.media }),
  })
}

export const scan_files = async (config = {}, deps = {}) => {
  const walked = await walk_of(config, deps)
  const objects = [...walked.roots.map(folder_object), ...walked.entries.map(file_object)]
  return objects.filter((object) => object !== null)
}
