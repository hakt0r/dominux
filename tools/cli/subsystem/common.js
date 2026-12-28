import { CATALOG } from '../../service/catalog/index.js'
import { attempt } from '../../../src/async.js'
export const entries_of = (deps) => (Array.isArray(deps.catalog) ? deps.catalog : CATALOG)
export const attempt_null = async (fn) => {
  const value = await attempt(fn)
  return value instanceof Error ? null : value
}
export const print_json = (value) => console.log(JSON.stringify(value, null, 2))
export const show_errors = (errors) => {
  for (const error of errors ?? []) console.error(`dominux: ${error.field ?? error.name ?? 'plan'}: ${error.message}`)
}
