export const STAGES = Object.freeze(['object', 'action', 'indirect'])
export const ROLES = Object.freeze({ object: 'find', action: 'do', indirect: 'with' })
export const PLACEHOLDERS = Object.freeze({ object: 'type to search', action: 'verb', indirect: 'argument' })
export const HINTS = Object.freeze([
  'enter run/browse · tab verbs · esc close',
  'enter run · tab argument · shift+tab back',
  'enter run · shift+tab back · esc close',
])
export const FORM_HINT = 'enter submit · tab field · esc cancel'
export const DIALOG_HINT = 'enter toggle/save · tab move · space toggle · esc cancel'
export const PANEL_ALPHA = 235
export const ARROW = '→'
export const KIND_LABELS = Object.freeze(['results', 'actions', 'targets'])
export const monogram = (label) => {
  const match = /[A-Za-z0-9]/.exec(String(label ?? ''))
  return match === null ? '?' : match[0].toUpperCase()
}
export const glyph_of = (entry) => {
  const icon = Array.from(String(entry?.icon ?? '').trim())
  return icon.length === 1 ? icon[0] : monogram(entry?.label)
}
