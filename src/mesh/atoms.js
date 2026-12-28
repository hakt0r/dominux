import { intern_names } from './x-windows.js'
const store_atoms = (state) => (atoms) => {
  state.atoms = atoms
  return atoms
}
const reset_atoms = (state) => (error) => {
  state.atoms_promise = null
  throw error
}
export const atoms_of = (state, names) => {
  if (state.atoms !== null) return Promise.resolve(state.atoms)
  if (state.atoms_promise !== null) return state.atoms_promise
  state.atoms_promise = intern_names(state.connection, names).then(store_atoms(state), reset_atoms(state))
  return state.atoms_promise
}
