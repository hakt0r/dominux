// selections — current owner of each selection atom.

export const create_selections = () => new Map()

export const set_owner = (state, selection, owner, time) => {
  if (owner === 0) state.selections.delete(selection)
  else state.selections.set(selection, { owner, time })
}

export const get_owner = (state, selection) => state.selections.get(selection) ?? null

export const clear_owner_of = (state, windowId) => {
  const lost = []
  for (const [atom, record] of state.selections) {
    if (record.owner === windowId) {
      state.selections.delete(atom)
      lost.push(atom)
    }
  }
  return lost
}
