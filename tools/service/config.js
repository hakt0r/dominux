import { readFile, writeFile, rename, remove, mkdir } from 'rt:io'
const the_error = (error) => error, the_null = () => null, CHOICES = Object.freeze(['inherit', 'builtin', 'system', 'bundle', 'off'])
export const services_config_path = (config_dir) => `${config_dir}/services.json`
const normalize_choice = (value) => {
  if (value === false || value === 'off' || value === 'disabled') return 'off'
  return typeof value === 'string' && CHOICES.includes(value) ? value : null
}
const normalize_choices = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const choices = {}
  for (const [name, raw] of Object.entries(value)) {
    const choice = normalize_choice(raw)
    if (choice !== null) choices[name] = choice
  }
  return choices
}

export const merge_choices = (...maps) => {
  const merged = {}
  for (const map of maps) Object.assign(merged, normalize_choices(map))
  return merged
}
const parse_services_config = (text) => {
  if (typeof text !== 'string') return Promise.resolve({ ok: true, services: {} })
  return Promise.resolve().then(() => JSON.parse(text)).then((value) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, error: 'services config must be an object', services: {} }
    }
    const source = value.services !== undefined && typeof value.services === 'object' ? value.services : value
    return { ok: true, services: normalize_choices(source) }
  }, (error) => ({ ok: false, error: error.message, services: {} }))
}
export const read_services_config = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  return text === null ? { ok: true, services: {} } : parse_services_config(text)
}
export const write_services_config = async (path, services) => {
  await mkdir(path.replace(/\/[^/]*$/, '')).catch(the_error)
  const temporary = `${path}.tmp-${Date.now()}`
  const body = JSON.stringify({ version: 1, services: normalize_choices(services) }, null, 2) + '\n'
  const written = await writeFile(temporary, body).then(() => null, the_error)
  if (written instanceof Error) return written
  const moved = await rename(temporary, path).then(() => null, the_error)
  if (moved instanceof Error) {
    await remove(temporary).catch(the_error)
    return moved
  }
  return null
}
