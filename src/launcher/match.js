const SEPARATOR = /[\s._\-/:,;()[\]{}]+/,
  MARKS = /\p{M}/gu,
  ASCII = /^[\x00-\x7f]*$/,
  DAY_MS = 86400000,
  HALF_LIFE_DAYS = 14
const MATCH_WEIGHT = 0.55,
  EXACT = 1,
  PREFIX = 0.95,
  WORD_START = 0.9,
  INITIALS = 0.85,
  SUBSEQUENCE_FLOOR = 0.6,
  SUBSEQUENCE_CEIL = 0.8
const KEYWORD_WEIGHT = 0.95, DETAIL_WEIGHT = 0.8, prepared = new WeakMap()
export const fold = (value) => {
  const text = String(value ?? '')
  return ASCII.test(text) ? text.toLowerCase() : text.normalize('NFKD').replace(MARKS, '').toLowerCase()
}
const is_separator = (character) => SEPARATOR.test(character)
const word_starts = (text) => {
  const starts = [0]
  for (let index = 1; index < text.length; index += 1) {
    if (!is_separator(text[index]) && is_separator(text[index - 1])) starts.push(index)
  }
  return starts
}
const initials = (text) => text.split(SEPARATOR).filter((word) => word.length > 0).map((word) => word[0]).join('')
const prepare = (text) => {
  const folded = fold(text)
  return Object.freeze({ text: folded, starts: Object.freeze(word_starts(folded)), initials: initials(folded) })
}
const subsequence_span = (query, text) => {
  let at = -1, first = -1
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
  for (const start of item.starts) if (hay.startsWith(needle, start)) return WORD_START
  if (item.initials.startsWith(needle)) return INITIALS
  const span = subsequence_span(needle, hay)
  return span === 0 ? 0 : SUBSEQUENCE_FLOOR + (SUBSEQUENCE_CEIL - SUBSEQUENCE_FLOOR) * (needle.length / span)
}
export const score_text = (query, text) => {
  const needle = fold(query)
  return needle === '' ? EXACT : score_prepared(needle, prepare(text))
}
const entry_of = (object) => {
  let entry = prepared.get(object)
  if (entry !== undefined) return entry
  entry = { label: null, keywords: null, detail: null }
  prepared.set(object, entry)
  return entry
}
const label_of = (object, entry) => (entry.label ??= prepare(object.label))
const keywords_of = (object, entry) => (entry.keywords ??= Object.freeze((object.keywords ?? []).map(prepare)))
const detail_of = (object, entry) => (entry.detail ??= prepare(object.detail ?? ''))
const best_keyword = (needle, keywords) =>
  keywords.reduce((best, keyword) => Math.max(best, score_prepared(needle, keyword)), 0)
export const score_object = (query, object) => {
  const needle = fold(query)
  return needle === '' ? EXACT : score_object_folded(needle, object)
}
const score_object_folded = (needle, object) => {
  const entry = entry_of(object), label = score_prepared(needle, label_of(object, entry))
  if (label >= PREFIX) return label
  const best = Math.max(label, best_keyword(needle, keywords_of(object, entry)) * KEYWORD_WEIGHT)
  return best >= DETAIL_WEIGHT ? best : Math.max(best, score_prepared(needle, detail_of(object, entry)) * DETAIL_WEIGHT)
}
export const decay = (age_ms) => 0.5 ** (Math.max(0, age_ms) / (DAY_MS * HALF_LIFE_DAYS))
export const usage_of = (entry, now) =>
  entry === null || entry === undefined ? 0 : Math.log1p(entry.count) * decay(now - entry.at)
export const learned = (weight) => weight / (1 + weight)
export const blend = (score, weight) => score * (MATCH_WEIGHT + (1 - MATCH_WEIGHT) * learned(weight))
const by_rank = (left, right) => right.score - left.score || right.weight - left.weight || left.order - right.order
export const rank = (query, items, { score, key, usage = null, now = 0 } = {}) => {
  const needle = fold(query), blank = needle === '', ranked = []
  for (const item of items) {
    const matched = score(item, needle)
    if (matched <= 0 && !blank) continue
    const weight = usage === null ? 0 : usage_of(usage.get(key(item)), now)
    ranked.push({ item, order: ranked.length, weight, score: blend(matched, weight) })
  }
  return ranked.sort(by_rank).map((entry) => entry.item)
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
