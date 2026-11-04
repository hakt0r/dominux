// media — the video, audio and picture files the `files` walk already found,
// promoted to their own object type so `play`/`view` and a `video`/`music`
// keyword query land on them directly.

import { create_object } from '../model.js'
import { catalog_walk, classify } from './files.js'

const KIND_WORDS = Object.freeze({
  video: Object.freeze(['video', 'videos']),
  audio: Object.freeze(['audio', 'music', 'sound']),
  image: Object.freeze(['image', 'images', 'picture', 'pictures', 'photo']),
})

const MEDIA_KINDS = Object.freeze(new Set(['video', 'audio', 'image']))

const walk_of = async (config, deps) =>
  typeof deps.walk === 'function' ? deps.walk() : catalog_walk(config, deps)

export const media_object = (entry) => {
  const classified = classify(entry.path)
  if (!MEDIA_KINDS.has(classified.media)) return null
  return create_object({
    id: `media:${entry.path}`,
    type: 'media',
    label: entry.name,
    detail: entry.path,
    keywords: [...KIND_WORDS[classified.media], classified.mime],
    source: 'media',
    payload: Object.freeze({ path: entry.path, mime: classified.mime, size: Number(entry.size) || 0, media: classified.media }),
  })
}

export const scan_media = async (config = {}, deps = {}) => {
  const walked = await walk_of(config, deps)
  return walked.entries.map(media_object).filter((object) => object !== null)
}
