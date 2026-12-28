import { assert, test } from 'test:runner'
import { create_cache, create_lru } from '../src/icon/cache.js'

test('the LRU evicts the least recently used entry past capacity', () => {
  const cache = create_cache({ capacity: 2 })
  assert.equal(cache.capacity, 2)
  cache.set('a', 1)
  cache.set('b', 2)
  assert.equal(cache.get('a'), 1, 'reading a makes it recent')
  cache.set('c', 3)
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('a'), 1)
  assert.equal(cache.get('c'), 3)
  assert.equal(cache.size, 2)
  assert.deepEqual(cache.keys(), ['a', 'c'])
})

test('updating a key keeps it recent and does not grow the cache', () => {
  const cache = create_lru({ capacity: 1 })
  cache.set('a', 1)
  cache.set('a', 2)
  assert.equal(cache.get('a'), 2)
  assert.equal(cache.size, 1)
  assert.equal(cache.has('a'), true)
  assert.equal(cache.has('missing'), false)
  assert.equal(cache.delete('a'), true)
  assert.equal(cache.size, 0)
})

test('the cache honours its injectable clock ttl', () => {
  let now = 1000
  const cache = create_cache({ capacity: 4, ttl_ms: 50, now: () => now })
  cache.set('a', 1)
  now = 1049
  assert.equal(cache.get('a'), 1)
  now = 1051
  assert.equal(cache.get('a'), undefined)
  assert.equal(cache.size, 0)
})

test('clear empties the cache and a non-positive capacity falls back to one', () => {
  const cache = create_cache({ capacity: 0 })
  assert.equal(cache.capacity, 1)
  cache.set('a', 1)
  cache.set('b', 2)
  assert.equal(cache.size, 1)
  cache.clear()
  assert.equal(cache.size, 0)
  assert.deepEqual(cache.keys(), [])
})
