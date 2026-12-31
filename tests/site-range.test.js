// site-range — the deployed site app forwards byte ranges for media and assets.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { fetch as site_fetch } from '../site/app/index.js'

const decoder = new TextDecoder()
const APP = new URL('../site/app/index.js', import.meta.url).pathname

const request = (path, headers = {}, method = 'GET') =>
  new Request(`http://dominux.local${path}`, { method, headers })

await test('site assets answer byte ranges with 206 and keep the security headers', async () => {
  const bytes = await readFile(APP)
  const size = bytes.byteLength
  const prefix = decoder.decode(bytes.slice(0, 17))
  if (typeof bytes.release === 'function') bytes.release()
  const response = await site_fetch(request('/index.js', { Range: 'bytes=0-16' }))
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-range'), `bytes 0-16/${size}`)
  assert.equal(response.headers.get('accept-ranges'), 'bytes')
  assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'public, max-age=300')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(await response.text(), prefix)
})

await test('site assets return 416 when the requested range is past the end', async () => {
  const bytes = await readFile(APP)
  const size = bytes.byteLength
  if (typeof bytes.release === 'function') bytes.release()
  const response = await site_fetch(request('/index.js', { Range: 'bytes=999999999-' }))
  assert.equal(response.status, 416)
  assert.equal(response.headers.get('content-range'), `bytes */${size}`)
  assert.equal(response.headers.get('accept-ranges'), 'bytes')
})

await test('missing media keeps the plain error type', async () => {
  const response = await site_fetch(request('/assets/features/demo.mp4'))
  assert.equal(response.status, 404)
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8')
})
