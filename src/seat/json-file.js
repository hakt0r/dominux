import { readFile } from 'rt:io'
import { the_error } from '../async.js'
export const parse_json = (text, label = '') => {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (error) {
    const what = label === '' ? 'JSON' : `${label} JSON`
    return { ok: false, errors: [`invalid ${what}: ${error.message}`] }
  }
}
export const read_text = async (io, path) =>
  Promise.resolve().then(() => (io.read ?? readFile)(path, { encoding: 'utf8' })).catch(the_error)
export const parent_of = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
