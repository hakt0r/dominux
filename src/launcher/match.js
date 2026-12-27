// match — query scoring and the learned-usage blend. A pure number pipeline:
// text in, ranked records out. No clock, no I/O.
//
// Preparation is cached per object: folding a label with `normalize('NFKD')`
// costs more than a whole keystroke's matching, so it happens once per object,
// not once per key.

const SEPARATOR = /[\s._\-/:,;()[\]{}]+/
const MARKS = /\p{M}/gu
const ASCII = /^[\x00-\x7f]*$/
const DAY_MS = 86400000
const HALF_LIFE_DAYS = 14
const MATCH_WEIGHT = 0.55
const EXACT = 1
const PREFIX = 0.95
const WORD_START = 0.9
const INITIALS = 0.85
const SUBSEQUENCE_FLOOR = 0.6
const SUBSEQUENCE_CEIL = 0.8
const KEYWORD_WEIGHT = 0.95
const DETAIL_WEIGHT = 0.8

const prepared = new WeakMap()

export const fold = (value) => {
  const text = String(value ?? '')
  if (ASCII.test(text)) return text.toLowerCase()
  return text.normalize('NFKD').replace(MARKS, '').toLowerCase()
}

const is_separator = (character) => SEPARATOR.test(character)

const word_starts = (text) => {
  const starts = [0]
  for (let index = 1; index < text.length; index += 1) {
    if (!is_separator(text[index]) && is_separator(text[index - 1])) starts.push(index)
  }
  return starts
}

const initials = (text) =>
  text
    .split(SEPARATOR)
    .filter((word) => word.length > 0)
    .map((word) => word[0])
    .join('')

const prepare = (text) => {
  const folded = fold(text)
  return Object.freeze({ text: folded, starts: Object.freeze(word_starts(folded)), initials: initials(folded) })
}

const subsequence_span = (query, text) => {
  let at = -1
  let first = -1
  for (const character of query) {
    at = text.indexOf(character, at + 1)
    if (at === -1) return 0
    if (first === -1) first = at
  }
  return at - first + 1
}

const score_prepared = (needle, item) => {
  const hay = item.text
  if (hay === '') return 0
  if (hay === needle) return EXACT
  if (hay.startsWith(needle)) return PREFIX
  for (const start of item.starts) {
    if (hay.startsWith(needle, start)) return WORD_START
  }
  if (item.initials.startsWith(needle)) return INITIALS
  const span = subsequence_span(needle, hay)
  if (span === 0) return 0
  return SUBSEQUENCE_FLOOR + (SUBSEQUENCE_CEIL - SUBSEQUENCE_FLOOR) * (needle.length / span)
}

export const score_text = (query, text) => {
  const needle = fold(query)
  if (needle === '') return EXACT
  return score_prepared(needle, prepare(text))
}

const entry_of = (object) => {
  let entry = prepared.get(object)
  if (entry !== undefined) return entry
  entry = { label: null, keywords: null, detail: null }
  prepared.set(object, entry)
  return entry
}

const label_of = (object, entry) => {
  if (entry.label === null) entry.label = prepare(object.label)
  return entry.label
}

const keywords_of = (object, entry) => {
  if (entry.keywords === null) entry.keywords = Object.freeze((object.keywords ?? []).map(prepare))
  return entry.keywords
}

const detail_of = (object, entry) => {
  if (entry.detail === null) entry.detail = prepare(object.detail ?? '')
  return entry.detail
}

const best_keyword = (needle, keywords) =>
  keywords.reduce((best, keyword) => Math.max(best, score_prepared(needle, keyword)), 0)

export const score_object = (query, object) => {
  const needle = fold(query)
  if (needle === '') return EXACT
  return score_object_folded(needle, object)
}

const score_object_folded = (needle, object) => {
  const entry = entry_of(object)
  const label = score_prepared(needle, label_of(object, entry))
  if (label >= PREFIX) return label
  const keyword = best_keyword(needle, keywords_of(object, entry)) * KEYWORD_WEIGHT
  const best = Math.max(label, keyword)
  if (best >= DETAIL_WEIGHT) return best
  return Math.max(best, score_prepared(needle, detail_of(object, entry)) * DETAIL_WEIGHT)
}

export const decay = (age_ms) => 0.5 ** (Math.max(0, age_ms) / (DAY_MS * HALF_LIFE_DAYS))

export const usage_of = (entry, now) =>
  entry === null || entry === undefined ? 0 : Math.log1p(entry.count) * decay(now - entry.at)

export const learned = (weight) => weight / (1 + weight)

export const blend = (score, weight) => score * (MATCH_WEIGHT + (1 - MATCH_WEIGHT) * learned(weight))

const by_rank = (left, right) =>
  right.score - left.score || right.weight - left.weight || left.order - right.order

export const rank = (query, items, { score, key, usage = null, now = 0 } = {}) => {
  const needle = fold(query)
  const blank = needle === ''
  const ranked = []
  for (const item of items) {
    const matched = score(item, needle)
    if (matched <= 0 && !blank) continue
    const weight = usage === null ? 0 : usage_of(usage.get(key(item)), now)
    ranked.push({ item, order: ranked.length, weight, score: blend(matched, weight) })
  }
  ranked.sort(by_rank)
  return ranked.map((entry) => entry.item)
}

export const rank_objects = (query, objects, options = {}) =>
  rank(query, objects, {
    ...options,
    score: (object, needle) => (needle === '' ? EXACT : score_object_folded(needle, object)),
    key: (object) => `object:${object.id}`,
  })

export const rank_actions = (query, actions, options = {}) =>
  rank(query, actions, {
    ...options,
    score: (action, needle) => (needle === '' ? EXACT : score_prepared(needle, prepare(action.label))),
    key: (action) => `action:${action.id}`,
  })
