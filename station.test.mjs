import test from 'node:test'
import assert from 'node:assert/strict'
import { Station } from './station.mjs'

test('manual requests take priority and survive disabling Auto DJ', () => {
  const s = new Station(10)
  s.add(3)
  s.add(6)
  assert.deepEqual(
    s.queue.slice(0, 2).map((x) => x.id),
    [3, 6],
  )
  s.setAuto(false)
  assert.equal(s.queue.length, 2)
  s.next()
  assert.equal(s.current, 3)
  s.next()
  assert.equal(s.current, 6)
  s.previous()
  assert.equal(s.current, 3)
  s.next()
  s.next()
  assert.equal(s.current, null)
  assert.equal(s.queue.length, 0)
})

test('automatic selection keeps a rolling queue for small and large folders', () => {
  for (const size of [1, 2, 5, 100]) {
    const s = new Station(size)
    for (let i = 0; i < 50; i++) {
      assert.equal(s.queue.length, 4)
      assert.equal(new Set([s.current, ...s.queue.map((x) => x.id)]).size, Math.min(5, size))
      s.next()
    }
  }
})

test('promoting and removing target a particular occurrence', () => {
  const s = new Station(8)
  s.add(2)
  s.add(2)
  const key = s.queue[2].key
  s.edit(key, 'promote')
  s.setAuto(false)
  assert.equal(s.queue[0].key, key)
  s.edit(s.queue[1].key, 'remove')
  assert.equal(s.queue.length, 2)
  assert.equal(s.queue[1].id, 2)
})
