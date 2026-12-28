import { noop } from '../async.js'
const handlers_for = (handlers, event) => {
  if (!handlers.has(event)) handlers.set(event, new Set())
  return handlers.get(event)
}
export const add_handler_to = (handlers, event, handler) => {
  if (typeof handler !== 'function') return noop
  const set = handlers_for(handlers, event)
  set.add(handler)
  return () => set.delete(handler)
}
export const add_handler = (state, event, handler) => add_handler_to(state.handlers, event, handler)
export const emit = (state, event, value) => {
  const set = state.handlers.get(event)
  if (set === undefined) return
  for (const handler of [...set]) handler(value)
}
