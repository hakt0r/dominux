// drm-plane-cache — plane lookups are memoised per fd and CRTC, and a closed
// card drops its entries so a recycled fd cannot see stale planes.

import { assert, test } from 'test:runner'
import { cached_plane, invalidate_plane_cache } from '../src/backend/drm_atomic.js'

const counting = (result = { id: 1 }) => {
  let calls = 0
  const lookup = async () => {
    calls += 1
    return result
  }
  return { lookup, calls: () => calls }
}

await test('cached_plane reuses one lookup per fd, CRTC and plane type', async () => {
  const loader = counting({ id: 7 })
  const first = await cached_plane(101, 10, 1, loader.lookup)
  const second = await cached_plane(101, 10, 1, loader.lookup)
  assert.equal(second, first, 'the same plane record is returned')
  assert.equal(loader.calls(), 1, 'the plane table is walked once')
})

await test('different CRTCs, plane types and fds do not share entries', async () => {
  const loader = counting({ id: 8 })
  await cached_plane(102, 10, 1, loader.lookup)
  await cached_plane(102, 10, 2, loader.lookup)
  await cached_plane(102, 11, 1, loader.lookup)
  await cached_plane(103, 10, 1, loader.lookup)
  assert.equal(loader.calls(), 4, 'each distinct key enumerates once')
})

await test('a null lookup is cached until the fd cache is invalidated', async () => {
  let calls = 0
  const lookup = async () => {
    calls += 1
    return null
  }
  await cached_plane(104, 10, 1, lookup)
  await cached_plane(104, 10, 1, lookup)
  assert.equal(calls, 1, 'a missing plane is not re-enumerated')
  await invalidate_plane_cache(104)
  await cached_plane(104, 10, 1, lookup)
  assert.equal(calls, 2, 'invalidation forces a fresh lookup')
})

await test('a failed lookup propagates and is not cached', async () => {
  let calls = 0
  const lookup = async () => {
    calls += 1
    if (calls === 1) throw new Error('ENOENT')
    return { id: 9 }
  }
  const failure = await cached_plane(107, 10, 1, lookup).catch((error) => error)
  assert.ok(failure instanceof Error, 'the lookup error propagates')
  const plane = await cached_plane(107, 10, 1, lookup)
  assert.equal(plane.id, 9, 'the retry succeeds')
  assert.equal(calls, 2, 'the failed attempt was not stored')
})

await test('invalidation clears one fd or every fd', async () => {
  const first = counting({ id: 1 })
  const second = counting({ id: 2 })
  await cached_plane(105, 10, 1, first.lookup)
  await cached_plane(106, 10, 1, second.lookup)
  await invalidate_plane_cache(105)
  await cached_plane(105, 10, 1, first.lookup)
  await cached_plane(106, 10, 1, second.lookup)
  assert.equal(first.calls(), 2, 'only the invalidated fd reloads')
  assert.equal(second.calls(), 1, 'the other fd stays cached')
  await invalidate_plane_cache()
  await cached_plane(106, 10, 1, second.lookup)
  assert.equal(second.calls(), 2, 'no argument clears the whole cache')
})
