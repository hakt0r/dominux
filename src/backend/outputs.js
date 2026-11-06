// outputs — discover every DRM card and merge its connectors into one RandR
// table. Card-local connector and CRTC ids are namespaced so two GPUs cannot
// collide; a duplicate connector name is qualified with its card index.

import { readDir } from 'rt:io'
import { open_drm, pick_mode, refresh_drm } from './drm.js'

const CARD_NAME = /^card(\d+)$/
const ID_BITS = 0xffffff
const the_error = (error) => error
const as_empty = () => []

export const card_index = (path) => {
  const match = CARD_NAME.exec(String(path).split('/').pop() ?? '')
  return match === null ? 0 : Number(match[1])
}

export const list_card_paths = async ({ dir = '/dev/dri', preferred = null, read = readDir } = {}) => {
  const entries = await Promise.resolve().then(() => read(dir)).catch(as_empty)
  const paths = entries
    .map((entry) => entry.name)
    .filter((name) => CARD_NAME.test(name))
    .sort((left, right) => card_index(left) - card_index(right))
    .map((name) => `${dir}/${name}`)
  if (preferred !== null && preferred !== undefined && !paths.includes(preferred)) paths.unshift(preferred)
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

export const namespaced_id = (value, index) =>
  (value === 0 ? 0 : index === 0 ? value : ((index + 1) << 24) | (value & ID_BITS))

const assign_crtc = (connector, resources, used) => {
  if (connector.crtcId > 0) {
    used.add(connector.crtcId)
    return connector.crtcId
  }
  if (connector.connected !== true) return 0
  const mask = connector.encoder?.possibleCrtcs ?? 0
  const allowed = resources.crtcs.filter((id, index) => mask === 0 || (mask & (1 << index)) !== 0)
  const free = allowed.find((id) => !used.has(id)) ?? allowed[0] ?? resources.crtcs[0] ?? 0
  if (free > 0) used.add(free)
  return free
}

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
  const used = new Set()
  return card.drm.connectors.map((connector) =>
    output_record(connector, card, assign_crtc(connector, card.drm.resources, used)))
}

const qualified_names = (records) => {
  const counts = new Map()
  for (const record of records) counts.set(record.name, (counts.get(record.name) ?? 0) + 1)
  return records.map((record) =>
    (counts.get(record.name) > 1 ? { ...record, name: `${record.cardIndex}:${record.name}` } : record))
}

const find_chosen = (records, chosen) => {
  if (chosen === null || chosen === undefined) return null
  return records.find((record) =>
    record.cardIndex === chosen.cardIndex && record.connectorId === chosen.connectorId) ?? null
}

export const merge_outputs = (cards, chosen = null) => {
  const records = qualified_names(cards.flatMap(card_outputs))
  const selected = find_chosen(records, chosen)
  if (selected === null) return records
  selected.active = true
  selected.primary = true
  selected.mode = chosen.mode ?? pick_mode({ modes: selected.modes })
  if (selected.mode !== null && selected.mode !== undefined) {
    selected.width = selected.mode.hdisplay
    selected.height = selected.mode.vdisplay
  }
  if (chosen.crtcId !== undefined && chosen.crtcId > 0) {
    selected.drmCrtcId = chosen.crtcId
    selected.crtc = namespaced_id(chosen.crtcId, chosen.cardIndex)
  }
  return records
}

const usable = (connector) =>
  connector.connected === true && connector.mode !== null && connector.mode !== undefined &&
  (connector.mode.hdisplay ?? 0) > 0 && (connector.mode.vdisplay ?? 0) > 0

const named_connector = (card, name) =>
  card.drm.connectors.find((connector) => connector.name === name) ?? null

const choose_connector = (card, name) => {
  const connected = card.drm.connectors.filter((connector) => connector.connected === true)
  if (name !== null && name !== undefined) {
    const named = connected.find((connector) => connector.name === name)
    if (named !== undefined) return named
  }
  return connected.find(usable) ?? connected[0] ?? null
}

const record_for = (card, connector) =>
  card_outputs(card).find((record) => record.connectorId === connector.id) ?? null

const chosen_entry = (card, connector, reason) => ({
  card,
  connector,
  crtcId: connector === null ? 0 : record_for(card, connector)?.drmCrtcId ?? 0,
  reason,
})

/** Pick the card and connector the session drives. config.card wins when it has
 * a usable connector; otherwise the first card with one is used. */
export const choose_driven = (cards, config = {}) => {
  const wanted = config.output ?? null
  const preferred = cards.find((card) => card.path === config.card) ?? null
  if (wanted !== null && preferred !== null) {
    const connector = named_connector(preferred, wanted)
    if (connector !== null && usable(connector)) {
      return chosen_entry(preferred, connector, `config.output ${wanted} on config.card`)
    }
  }
  if (wanted !== null) {
    for (const card of cards) {
      const connector = named_connector(card, wanted)
      if (connector !== null && usable(connector)) {
        return chosen_entry(card, connector, `config.output ${wanted}`)
      }
    }
  }
  if (preferred !== null) {
    const connector = choose_connector(preferred, wanted)
    if (connector !== null && usable(connector)) {
      return chosen_entry(preferred, connector, 'config.card has a connected output')
    }
  }
  for (const card of cards) {
    const connector = choose_connector(card, null)
    if (connector !== null && usable(connector)) {
      return chosen_entry(card, connector, 'first card with a connected, modesetting output')
    }
  }
  return null
}

/** Refresh every known card and open any cardN that appeared after start-up. */
export const refresh_cards = async (cards, options = {}) => {
  const { dir = '/dev/dri', preferred = null, open = open_drm, read = readDir } = options
  const paths = await list_card_paths({ dir, preferred, read })
  const known = new Map(cards.map((card) => [card.path, card]))
  const refreshed = []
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
