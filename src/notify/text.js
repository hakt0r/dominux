export const text_of = (value) => String(value ?? '')
export const clip = (value, max) => {
  const text = text_of(value)
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}
