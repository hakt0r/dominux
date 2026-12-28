import { readDir } from 'rt:io'
import { open_drm, pick_mode, refresh_drm } from './drm.js'
import { has_mode, pick_crtc } from './layout.js'
import { as_empty_array, the_error } from '../async.js'
export { diff_outputs, pick_crtc } from './layout.js'
const CARD_NAME = /^card(\d+)$/, ID_BITS = 0xffffff
const card_index = (path) => {
  const match = CARD_NAME.exec(String(path).split('/').pop() ?? '')
  return match === null ? 0 : Number(match[1])
}
export const as_list = (value) => {
  if (value == null) return null
  const entries = Array.isArray(value) ? value : String(value).split(',')
  const list = entries.map((entry) => String(entry).trim()).filter(Boolean)
  return list.length === 0 ? null : list
}
const card_allowlist = (config = {}) => as_list(config?.cards)
const output_allowlist = (config = {}) => as_list(config?.outputs)
export const scope_of = (config = {}) => ({ cards: card_allowlist(config), outputs: output_allowlist(config) })
export const scope_card = (card, scope = null) => {
  if (card == null || scope == null) return card
  const cards = as_list(scope.cards), outputs = as_list(scope.outputs)
  if (cards !== null && !cards.includes(card.path)) return null
  if (outputs === null) return card
  const connectors = (card.drm?.connectors ?? []).filter((connector) => outputs.includes(connector.name))
  const ids = new Set(connectors.map((connector) => connector.id)), resources = card.drm?.resources
  return {
    ...card,
    drm: {
      ...card.drm,
      connectors,
      ...(Array.isArray(resources?.connectors)
        ? { resources: { ...resources, connectors: resources.connectors.filter((id) => ids.has(id)) } }
        : {}),
    },
  }
}
export const scope_cards = (cards, scope = null) =>
  (Array.isArray(cards) ? cards : [])
    .map((card) => scope_card(card, scope)).filter((card) => card !== null)
export const list_card_paths = async ({ dir = '/dev/dri', preferred = null, allowed = null, read = readDir } = {}) => {
  const entries = await Promise.resolve().then(() => read(dir)).catch(as_empty_array), allowed_list = as_list(allowed)
  const allowed_set = allowed_list === null ? null : new Set(allowed_list),
    paths = entries
      .map((entry) => entry.name).filter((name) => CARD_NAME.test(name))
      .sort((left, right) => card_index(left) - card_index(right)).map((name) => `${dir}/${name}`)
      .filter((path) => allowed_set === null || allowed_set.has(path))
  if (preferred != null && (allowed_set === null || allowed_set.has(preferred)) && !paths.includes(preferred)) {
    paths.unshift(preferred)
  }
  return paths
}
export const open_cards = async (paths, open = open_drm) => {
  const cards = []
  for (const path of paths) {
    const drm = await Promise.resolve().then(() => open(path)).catch(the_error)
    if (drm instanceof Error) {
      console.error(`dominux: cannot open ${path}: ${drm.message}`)
      continue
    }
    cards.push({ index: card_index(path), path, drm })
  }
  return cards
}
export const namespaced_id = (
  value,
  index,
) => (value === 0 ? 0 : index === 0 ? value : ((index + 1) << 24) | (value & ID_BITS))
const output_record = (connector, card, crtc) => ({
  name: connector.name,
  id: namespaced_id(connector.id, card.index),
  crtc: namespaced_id(crtc, card.index),
  drmCrtcId: crtc,
  cardIndex: card.index,
  cardPath: card.path,
  connectorId: connector.id,
  width: connector.width,
  height: connector.height,
  x: 0,
  y: 0,
  mmWidth: connector.mmWidth,
  mmHeight: connector.mmHeight,
  connected: connector.connected,
  primary: false,
  active: false,
  mode: null,
  modes: connector.modes ?? [],
})
const card_outputs = (card) => {
  const claimed = card.drm.connectors.map((connector) => connector.crtcId ?? 0).filter((id) => id > 0)
  const used = new Set(claimed)
  return card.drm.connectors.map((connector) =>
    output_record(connector, card, pick_crtc(connector, card.drm.resources, used))
  )
}
const qualified_names = (records) => {
  const counts = new Map()
  for (const record of records) counts.set(record.name, (counts.get(record.name) ?? 0) + 1)
  return records.map((
    record,
  ) => (counts.get(record.name) > 1 ? { ...record, name: `${record.cardIndex}:${record.name}` } : record))
}
const is_record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const map_spec = (key, value) => {
  if (value === true) return { id: key, active: true }
  if (value === false) return { id: key, active: false }
  if (!is_record(value)) return null
  return { ...value, id: value.id ?? key }
}
const is_single_spec = (value) =>
  value.id !== undefined || value.cardIndex !== undefined || value.connectorId !== undefined
const selection_specs = (selection) => {
  if (selection == null) return []
  if (Array.isArray(selection)) return selection.filter(is_record)
  if (selection instanceof Map) return [...selection].map(([key, value]) => map_spec(key, value)).filter(is_record)
  if (!is_record(selection)) return []
  if (Array.isArray(selection.outputs)) return selection.outputs.filter(is_record)
  if (is_single_spec(selection)) return [{ ...selection, primary: selection.primary ?? true }]
  return Object.entries(selection).map(([key, value]) => map_spec(key, value)).filter(is_record)
}
const same_identity = (record, spec) =>
  (spec.id !== undefined && String(spec.id) === String(record.id)) ||
  (spec.name !== undefined && spec.name === record.name) ||
  (spec.cardIndex !== undefined && spec.connectorId !== undefined &&
    record.cardIndex === spec.cardIndex && record.connectorId === spec.connectorId)
const apply_mode = (record, mode) => {
  if (!has_mode(mode)) return
  record.mode = mode
  record.width = mode.hdisplay
  record.height = mode.vdisplay
}
const apply_crtc = (record, spec) => {
  const id = spec.crtcId > 0 ? spec.crtcId : spec.drmCrtcId > 0 ? spec.drmCrtcId : 0
  if (id <= 0) return
  record.drmCrtcId = id
  record.crtc = namespaced_id(id, record.cardIndex)
}
const apply_spec = (record, spec) => {
  const active = spec.active !== false
  const mode = active ? spec.mode ?? pick_mode({ modes: record.modes }) : spec.mode ?? null
  record.active = active
  record.primary = spec.primary === true
  if (spec.x !== undefined) record.x = spec.x
  if (spec.y !== undefined) record.y = spec.y
  apply_mode(record, mode)
  apply_crtc(record, spec)
}
const apply_selection = (records, selection) => {
  for (const spec of selection_specs(selection)) {
    const record = records.find((entry) => same_identity(entry, spec))
    if (record !== undefined) apply_spec(record, spec)
  }
}
export const merge_outputs = (cards, selection = null, scope = null) => {
  const records = qualified_names(scope_cards(cards, scope).flatMap(card_outputs))
  apply_selection(records, selection)
  return records
}
const usable = (connector) => connector.connected === true && has_mode(connector.mode)
const named_connector = (card, name) => card.drm.connectors.find((connector) => connector.name === name) ?? null
const choose_connector = (card, name) => {
  const connected = card.drm.connectors.filter((connector) => connector.connected === true)
  if (name != null) {
    const named = connected.find((connector) => connector.name === name)
    if (named !== undefined) return named
  }
  return connected.find(usable) ?? connected[0] ?? null
}
const record_for = (card, connector) => card_outputs(card).find((record) => record.connectorId === connector.id) ?? null
const chosen_entry = (card, connector, reason) => ({
  card,
  connector,
  crtcId: connector === null ? 0 : record_for(card, connector)?.drmCrtcId ?? 0,
  reason,
})
export const choose_driven = (cards, config = {}) => {
  const allowed_cards = cards.filter((card) =>
    config.cards == null || as_list(config.cards)?.includes(card.path) !== false
  )
  const scoped = scope_cards(allowed_cards, { cards: null, outputs: config.outputs ?? null })
  const wanted = config.output ?? null, preferred = scoped.find((card) => card.path === config.card) ?? null
  if (wanted !== null && preferred !== null) {
    const connector = named_connector(preferred, wanted)
    if (connector !== null && usable(connector)) {
      return chosen_entry(preferred, connector, `config.output ${wanted} on config.card`)
    }
  }
  if (wanted !== null) {
    for (const card of scoped) {
      const connector = named_connector(card, wanted)
      if (connector !== null && usable(connector)) return chosen_entry(card, connector, `config.output ${wanted}`)
    }
  }
  if (preferred !== null) {
    const connector = choose_connector(preferred, wanted)
    if (connector !== null && usable(connector)) {
      return chosen_entry(preferred, connector, 'config.card has a connected output')
    }
  }
  for (const card of scoped) {
    const connector = choose_connector(card, null)
    if (connector !== null && usable(connector)) {
      return chosen_entry(card, connector, 'first card with a connected, modesetting output')
    }
  }
  return null
}
export const refresh_cards = async (cards, options = {}) => {
  const { dir = '/dev/dri', preferred = null, allowed = null, open = open_drm, read = readDir } = options
  const paths = await list_card_paths({ dir, preferred, allowed, read })
  const known = new Map(cards.map((card) => [card.path, card])), refreshed = []
  for (const path of paths) {
    const previous = known.get(path)
    if (previous !== undefined) {
      const drm = await Promise.resolve().then(() => refresh_drm(previous.drm)).catch(the_error)
      refreshed.push(drm instanceof Error ? previous : { ...previous, drm })
      continue
    }
    const drm = await Promise.resolve().then(() => open(path)).catch(the_error)
    if (drm instanceof Error) {
      console.error(`dominux: cannot open ${path}: ${drm.message}`)
      continue
    }
    refreshed.push({ index: card_index(path), path, drm })
  }
  return refreshed
}
