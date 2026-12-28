import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'

const terminate = onSignal(SIG.SIGTERM)
const interrupt = onSignal(SIG.SIGINT)

let finish = () => {}

const done = new Promise((resolve) => {
  finish = () => resolve()
})

const stop = effect(() => {
  if (terminate.value > 0 || interrupt.value > 0) finish()
})

console.log('fixture-ready')

await done

stop()
terminate.dispose?.()
interrupt.dispose?.()
console.error('fixture-stopped')
