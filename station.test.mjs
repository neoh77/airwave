import test from 'node:test'
import assert from 'node:assert/strict'
import { Station } from './station.mjs'

test('automatic bumpers preserve manual order and count finished songs only', () => {
  const s = new Station(5)
  s.setAuto(false)
  s.setBumpers(2, 2)
  for (const id of [1, 2, 3, 4]) s.add(id)
  s.next() // Skip the initial selection.
  s.finish()
  assert.equal(s.current, 2)
  assert.equal(s.songsSinceBumper, 1)
  s.finish()
  assert.ok([5, 6].includes(s.current))
  assert.deepEqual(
    s.queue.map((x) => x.id),
    [3, 4],
  )
  s.finish()
  assert.equal(s.current, 3)
  s.finish()
  assert.equal(s.current, 4)
  s.finish()
  assert.equal(s.current, null)
})

test('Auto DJ never picks bumpers as songs and avoids consecutive bumper repeats', () => {
  const s = new Station(2)
  s.setBumpers(2, 1)
  for (let i = 0; i < 10; i++) {
    const previous = s.lastBumper
    const next = s.queue[0]
    s.finish()
    assert.notEqual(s.current, previous)
    assert.ok([2, 3].includes(s.current))
    assert.ok(s.queue.every((x) => x.id < 2))
    s.finish()
    assert.equal(s.current, next.id)
  }
})

test('manual bumpers reset the interval and do not trigger another automatic bumper', () => {
  const s = new Station(3)
  s.setBumpers(1, 1)
  s.add(3)
  s.add(1)
  s.finish()
  assert.equal(s.current, 3)
  assert.throws(() => s.setBumpers(0, 0))
  s.finish()
  assert.equal(s.current, 1)
  s.schedule(0)
  s.finish()
  assert.ok(s.current < 3)
  assert.throws(() => s.schedule(1.2))
  assert.throws(() => s.schedule(-1))
  s.add(3)
  s.setBumpers(0, 0)
  assert.ok(s.queue.every((x) => x.id < 3))
  assert.ok(s.history.every((id) => id < 3))
  assert.throws(() => s.schedule(1))
})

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
