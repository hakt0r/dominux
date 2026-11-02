// dispatch — bind the shared core handlers and ctx factory to the shared router.

import { CORE_HANDLERS, create_dispatch, make_ctx } from 'rt:x11/server'

export const dispatch = create_dispatch({ core: CORE_HANDLERS, make_ctx })
