import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Presenter, announcement, configuration, defaults } from './presenter.mjs'
import { Station } from './station.mjs'

const now = Date.parse('2026-06-01T09:30:40Z')
const tracks = [
  { title: 'Afterglow', artist: 'Nova Lane', duration: 30 },
  { title: 'Westward', artist: 'Atlas Park', duration: 30 },
  { title: 'Drift Away', artist: 'Unknown artist', duration: 30 },
]
const config = { ...defaults, enabled: true, every: 1, timezone: 'Europe/London' }
const audio = { duration: 6, wav: Buffer.from('speech') }
function setup(t, render = async () => audio) {
  const dir = mkdtempSync(join(tmpdir(), 'presenter-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const presenter = new Presenter(config, { render }, join(dir, 'break.wav'))
  const station = new Station(3)
  station.setAuto(false)
  station.add(1)
  station.add(2)
  return { presenter, station }
}

test('scripts use the station time zone at the transition and omit missing tags', (t) => {
  const script = announcement(config, tracks[0], tracks[1], now + 30000, 0)
  assert.match(script, /10:31 AM/)
  assert.match(script, /Alex, your AI host on Airwave/)
  assert.match(script, /Afterglow by Nova Lane/)
  assert.match(script, /Westward by Atlas Park/)
  const simple = announcement({ ...config, time: false }, {}, tracks[2], now, 1)
  assert.match(simple, /Drift Away/)
  assert.doesNotMatch(simple, /unknown|undefined|It's/i)
  assert.throws(() => configuration({ ...config, timezone: 'invalid' }))
  assert.throws(() => configuration({ ...config, every: 0 }))
  assert.throws(() => configuration({ ...config, seconds: 31 }))
})

test('changing the next request discards ready speech and generates a fresh introduction', async (t) => {
  const { station, presenter: p } = setup(t)
  await p.prepare(station, tracks, 0, now)
  station.edit(station.queue[1].key, 'promote')
  await p.prepare(station, tracks, 1, now + 1000)
  const clip = p.finish(station, now + 30000)
  assert.match(clip.text, /Drift Away/)
  assert.doesNotMatch(clip.text, /Westward/)
  station.finish()
  assert.equal(station.current, 2)
  assert.equal(p.completed, 0)
})

test('last-moment queue and clock changes are checked again at EOF', async (t) => {
  const { station, presenter: p } = setup(t)
  await p.prepare(station, tracks, 0, now)
  station.edit(station.queue[0].key, 'remove')
  assert.equal(p.finish(station, now + 30000), undefined)
  await p.prepare(station, tracks, 0, now)
  assert.equal(p.finish(station, now + 120000), undefined)
})

test('unknown duration omits the time, and changing settings invalidates pending speech', async (t) => {
  const { station, presenter: p } = setup(t)
  await p.prepare(station, [{ ...tracks[0], duration: 0 }, ...tracks.slice(1)], 0, now)
  assert.doesNotMatch(p.job.text, /It's/)
  p.configure({ ...config, enabled: false })
  assert.equal(p.finish(station, now), undefined)
  assert.equal(p.completed, 0)
  assert.equal(p.job, null)
})

test('a queued replacement while rendering cannot reuse the abandoned clip', async (t) => {
  const work = Promise.withResolvers()
  const { station, presenter: p } = setup(t, () => work.promise)
  const initial = p.prepare(station, tracks, 0, now)
  station.edit(station.queue[0].key, 'remove')
  await p.prepare(station, tracks, 1, now + 1000)
  work.resolve(audio)
  await initial
  assert.equal(p.job, null)
  await p.prepare(station, tracks, 2, now + 2000)
  assert.match(p.finish(station, now + 30000).text, /Drift Away/)
})

test('automatic and manual bumpers defer the host without counting as songs', async (t) => {
  const { station, presenter: p } = setup(t)
  p.configure({ ...config, every: 2 })
  station.setBumpers(1, 2)
  assert.equal(p.eligible(station), false)
  p.finish(station)
  station.finish()
  assert.equal(p.eligible(station), false)
  p.finish(station)
  station.finish()
  assert.equal(station.current, 3)
  p.finish(station)
  station.finish()
  assert.equal(p.completed, 2)
  station.add(3)
  assert.equal(p.eligible(station), false)
  station.edit(station.queue[0].key, 'remove')
  assert.equal(p.eligible(station), false)
  station.add(0)
  assert.equal(p.eligible(station), true)
})

test('late, failed and overlong jobs never block a transition or carry over', async (t) => {
  const pending = Promise.withResolvers()
  const { station, presenter: p } = setup(t, () => pending.promise)
  const work = p.prepare(station, tracks, 0, now)
  assert.equal(p.finish(station, now + 30000), undefined)
  station.finish()
  assert.equal(station.current, 1)
  pending.resolve(audio)
  await work
  assert.equal(p.job, null)
  p.worker.render = async () => {
    throw Error('offline')
  }
  await p.prepare(station, tracks, 0, now)
  assert.equal(p.finish(station, now + 30000), undefined)
  p.worker.render = async () => ({ ...audio, duration: 16 })
  await p.prepare(station, tracks, 0, now)
  assert.equal(p.finish(station, now + 30000), undefined)
})
