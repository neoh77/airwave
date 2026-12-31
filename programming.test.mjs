import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { Station } from './station.mjs'
import { Analyzer, describe, measureAudio } from './analysis.mjs'
import {
  defaults,
  options,
  annotation,
  choose,
  matches,
  playlist,
  gain,
  fits,
} from './programming.mjs'

function setup(size, rules, results = new Map()) {
  const tracks = Array.from({ length: size }, (_, id) => ({
    id,
    path: String(id),
    artist: id < 2 ? 'A' : 'B',
    album: 'Same',
  }))
  const s = new Station(size)
  s.choose = (station) => choose(station, tracks, results, { ...defaults, ...rules })
  s.replan()
  return s
}

test('Auto DJ favors matching analysis while manual picks and rotation win', () => {
  const close = { bpm: 125, genre: 'House', key: 'Cm', energy: 70 }
  const data = new Map([
    ['0', close],
    ['1', close],
    ['2', { bpm: 90, genre: 'Jazz', key: 'D', energy: 15 }],
  ])
  const s = setup(3, { intelligent: true }, data)
  assert.equal(s.queue[0].id, 1)
  s.add(2)
  s.add(0)
  assert.deepEqual(s.queue.map((x) => x.id).slice(0, 3), [2, 0, 1])
  const strict = setup(3, { intelligent: true, artist: 1, album: 1 }, data)
  assert.equal(strict.queue[0].id, 2)
  assert.equal(strict.queue[0].relaxed, 'album')
})

test('Auto DJ handles missing data, bumpers and impossible rules', () => {
  const s = setup(1, { intelligent: true, song: 5, artist: 3, album: 1 })
  s.setBumpers(1, 1)
  for (let i = 0; i < 10; i++) {
    assert.equal(s.queue.length, 4)
    assert.equal(s.queue[0].id, 0)
    assert.equal(s.queue[0].relaxed, 'song, artist, album')
    s.finish()
    assert.equal(s.current, 1)
    s.finish()
  }
  const more = setup(6, { song: 5 })
  more.started = true
  for (let i = 0; i < 30; i++) {
    more.next()
    assert.ok(!more.history.slice(-5).includes(more.current))
  }
})

test('a bumper after every song preserves the full 100-song rotation window', () => {
  const s = setup(101, { song: 100 })
  s.setBumpers(1, 1)
  s.started = true
  const played = []
  for (let i = 0; i < 250; i++) {
    assert.ok(!played.slice(-100).includes(s.current))
    played.push(s.current)
    s.finish()
    assert.equal(s.current, 101)
    assert.equal(s.queue[0].relaxed, '')
    s.finish()
  }
  assert.deepEqual(s.history.filter(id => id < s.size), played.slice(-100))
  assert.equal(s.history.length, 200)
})

test('playlist filters combine tagged fields, optional rating and UTC last played', () => {
  const rule = playlist({
    name: 'Soul',
    genre: 'soul',
    decade: 1990,
    rating: 3,
    before: '2025-02-01',
  })
  const track = { genre: 'Soul', year: 1999 }
  assert.ok(matches(track, { rating: 4 }, rule))
  assert.ok(!matches(track, { rating: 2 }, rule))
  assert.ok(!matches({ ...track, year: 2000 }, { rating: 5 }, rule))
  assert.ok(!matches(track, { rating: 4, played: Date.parse(rule.before) }, rule))
  assert.throws(() => options({ ...defaults, artist: 101 }))
  assert.throws(() => annotation({ cue: 12, rating: 4 }, 10))
  assert.throws(() => playlist({ ...rule, decade: 1995 }))
})

test('talk-over needs a reliable window with a second to spare; manual zero forces a break', () => {
  const analysis = { intro: 10, confident: true }
  assert.ok(fits(9, {}, analysis))
  assert.ok(!fits(9.1, {}, analysis))
  assert.ok(!fits(3, { cue: 0 }, analysis))
  assert.ok(!fits(3, {}, { ...analysis, confident: false }))
  assert.ok(fits(3, { cue: 4 }))
  assert.ok(!fits(3, {}))
  const samples = Int16Array.from({ length: 80000 }, (_, i) => {
    const t = i / 8000
    if (t < 5) return 5000 * Math.sin(2 * Math.PI * 110 * t)
    const phase = 2 * Math.PI * (170 * t + 10 * Math.sin(4 * t))
    return 5000 * (Math.sin(phase) + Math.sin(4 * phase))
  })
  const estimated = describe(samples)
  assert.ok(estimated.confident && Math.abs(estimated.intro - 5) <= 1)
})

test('EBU measurements, playback gain and cache invalidation preserve source files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'airwave-meter-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'song.wav')
  const file = join(dir, 'cache')
  const tone = (out, filter) =>
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=7',
      '-af',
      filter,
      out,
    ])
  tone(path, "volume='if(lt(mod(t,0.5),0.1),1,0.2)':eval=frame")
  const bytes = await readFile(path)
  const analyzer = new Analyzer()
  async function scan() {
    analyzer.start(file, [{ path, genre: 'Rock' }], true)
    assert.equal((await once(analyzer.worker, 'exit'))[0], 0)
    return analyzer.results.get(path)
  }
  const data = await scan()
  assert.equal(data.genre, 'Rock')
  assert.equal(data.bpm, 120)
  assert.ok(data.key && data.energy > 0)
  assert.deepEqual(await readFile(path), bytes)
  assert.deepEqual(await scan(), data)
  tone(path, 'volume=1.5')
  const changed = await scan()
  assert.notEqual(changed.lufs, data.lufs)
  const out = join(dir, 'adjusted.wav')
  tone(out, `volume=1.5,volume=${gain(changed)}dB`)
  assert.ok(Math.abs((await measureAudio(out)).lufs + 16) < 0.3)
  assert.equal(gain({ lufs: -30, peak: -1 }), -1)
  assert.equal(gain(), 0)
})
