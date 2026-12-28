const ENABLED_STATES = new Set(['enabled', 'enabled-runtime', 'static', 'alias', 'indirect', 'generated'])
export const is_enabled_state = (state) => ENABLED_STATES.has(state)
