// entries — `readDir` yields `{ name, path, kind }` records in the runtime and
// plain names in tests, so every catalog normalises its listings here.

export const entries_of = (value) => (Array.isArray(value) ? value : [])

export const name_of = (entry) => (typeof entry === 'string' ? entry : String(entry?.name ?? ''))

export const is_dir = (entry) =>
  typeof entry === 'object' && entry !== null && entry.kind === 'dir'
