import { the_error } from '../async.js'
import { build_adapter, LIBRARY, open_libc } from './mesh-libc.js'
let loading = null, backend = null
export const load_backend = async (library = LIBRARY) => {
  if (backend !== null && library === LIBRARY) return backend
  if (loading === null && library === LIBRARY) {
    loading = open_libc(library)
      .then(({ lib, calls }) => build_adapter(lib, calls), the_error).then((opened) => {
        if (opened instanceof Error) {
          loading = null
          return opened
        }
        backend = opened
        return opened
      })
  }
  if (library !== LIBRARY) {
    const opened = await open_libc(library).catch(the_error)
    return opened instanceof Error ? opened : build_adapter(opened.lib, opened.calls)
  }
  return loading
}
