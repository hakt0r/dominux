// dispatch — bind dominux's core handlers and ctx factory to the shared router.

import { create_dispatch } from 'rt:x11/server'
import { CORE_HANDLERS } from './core/index.js'
import { make_ctx } from './ctx.js'

export const dispatch = create_dispatch({ core: CORE_HANDLERS, make_ctx })
