import { create_object } from '../model.js'
import { classify, KIND_WORDS, MEDIA_KINDS, walk_of } from './files.js'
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
    payload: Object.freeze({
      path: entry.path,
      mime: classified.mime,
      size: Number(entry.size) || 0,
      media: classified.media,
    }),
  })
}
export const scan_media = async (config = {}, deps = {}) =>
  (await walk_of(config, deps)).entries.map(media_object).filter((object) => object !== null)
