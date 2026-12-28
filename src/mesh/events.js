import { as_error } from '../async.js'
import { add_handler_to } from './handlers.js'
const catch_async = (value, on_error) => {
  if (value === null || typeof value !== 'object' || typeof value.then !== 'function') return
  value.catch(on_error)
}
const report_async = (handlers, event) => (error) => {
  if (event === 'error') return
  const set = handlers.get('error')
  if (set === undefined) return
  for (const handler of [...set]) handler(as_error(error))
}
export const create_emitter = () => {
  const handlers = new Map()
  const on = (event, handler) => add_handler_to(handlers, event, handler)
  const emit = (event, value) => {
    const set = handlers.get(event)
    if (set === undefined) return
    for (const handler of [...set]) catch_async(handler(value), report_async(handlers, event))
  }
  return { on, emit }
}
