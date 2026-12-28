import { env, readFile, writeFile } from 'rt:io'
import { exit, onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'

const counter = env('FLAKY_COUNTER')
const the_null = () => null

const previous = await readFile(counter, { encoding: 'utf8' }).catch(the_null)
if (previous === null || previous.trim() === '0') {
  await writeFile(counter, '1')
  console.error('fixture-first-run')
  exit(1)
}

console.log('fixture-stable')
const terminate = onSignal(SIG.SIGTERM)
const interrupt = onSignal(SIG.SIGINT)
let finish = () => {}
const done = new Promise((resolve) => {
  finish = () => resolve()
})
const stop = effect(() => {
  if (terminate.value > 0 || interrupt.value > 0) finish()
})
await done
stop()
terminate.dispose?.()
interrupt.dispose?.()
