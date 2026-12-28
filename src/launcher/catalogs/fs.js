import { readDir, readFile, stat } from 'rt:io'
import { as_empty_array, the_null } from '../../async.js'
export const as_list = (path) => Promise.resolve().then(() => readDir(path)).catch(as_empty_array)
export const as_stat = (path) => stat(path).catch(the_null)
export const as_text = (path) => readFile(path, { encoding: 'utf8' }).catch(the_null)
