export const parse_json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
