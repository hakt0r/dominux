// progress — the pure half of the update TUI: byte/ETA formatting and the
// Kalman filter behind the speed readout.

import { assert, test } from 'test:runner'
import { format_bytes, format_eta, Kalman } from '../tools/tui/progress.js'

await test('bytes and ETA format for the progress line', () => {
  assert.equal(format_bytes(0), '0 B')
  assert.equal(format_bytes(1023), '1023 B')
  assert.equal(format_bytes(1536), '1.5 KiB')
  assert.equal(format_bytes(35 * 1024 * 1024), '35 MiB')
  assert.equal(format_eta(65), '01:05')
  assert.equal(format_eta(3725), '1:02:05')
  assert.equal(format_eta(-1), '--:--')
  assert.equal(format_eta(Number.NaN), '--:--')
})

await test('the Kalman filter converges on a steady speed', () => {
  const filter = new Kalman()
  let value = 0
  for (let step = 0; step < 40; step++) value = filter.update(2 * 1024 * 1024, 0.1)
  assert.ok(Math.abs(value - 2 * 1024 * 1024) < 2 * 1024 * 1024 * 0.02, `settled at ${value}`)
})

await test('the Kalman filter follows a step without overshoot', () => {
  const filter = new Kalman()
  filter.update(1 * 1024 * 1024, 0.1)
  let value = 0
  for (let step = 0; step < 20; step++) value = filter.update(5 * 1024 * 1024, 0.1)
  assert.ok(value > 4 * 1024 * 1024, `settled near the new speed: ${value}`)
  assert.ok(value <= 5 * 1024 * 1024 + 1, `no overshoot: ${value}`)
})
