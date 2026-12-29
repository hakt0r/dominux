import { staticHandler } from 'rt:apps'

const dir = new URL('.', import.meta.url).pathname.replace(/\/$/, '')
const serve = staticHandler(dir)

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; script-src 'self' 'unsafe-inline'",
}

const pathname_of = (request) => new URL(request.url, 'http://dominux.local').pathname

const TEXT = new Set(['/install.sh', '/SHA256SUMS'])

const MEDIA = new Map([
  ['.webm', 'video/webm'],
  ['.mp4', 'video/mp4'],
])

const media_type = (pathname) => {
  for (const [ext, type] of MEDIA) if (pathname.endsWith(ext)) return type
  return null
}

const cache_for = (pathname) => {
  if (pathname.startsWith('/releases/')) return 'public, max-age=31536000, immutable'
  if (pathname === '/latest.json' || pathname === '/SHA256SUMS') return 'no-store'
  return 'public, max-age=300'
}

// rt-core's response head scan skips the first header line, so a leading
// content-type is emitted twice; move it behind the headers we set here.
const defer_type = (response) => {
  const type = response.headers.get('content-type')
  if (type === null) return response
  response.headers.delete('content-type')
  response.headers.set('content-type', type)
  return response
}

const decorate = (response, pathname) => {
  for (const [name, value] of Object.entries(SECURITY)) response.headers.set(name, value)
  response.headers.set('cache-control', cache_for(pathname))
  if (TEXT.has(pathname)) response.headers.set('content-type', 'text/plain; charset=utf-8')
  const type = media_type(pathname)
  if (type !== null) response.headers.set('content-type', type)
  return defer_type(response)
}

export const fetch = async (request) => {
  const pathname = pathname_of(request)
  const response = await serve(request)
  return decorate(response, pathname)
}
