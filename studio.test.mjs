import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { studioSettings, studioDefaults, showAt, weatherLine, greeting } from './studio.mjs'
import { Audience } from './audience.mjs'
import { Station } from './station.mjs'
import { blend, Broadcast } from './stream.mjs'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

test('daily shows handle overnight shifts, time zones and exact boundaries', () => {
  const show = { start: '22:00', end: '02:00', name: 'Pat', title: 'Night', voice: 'am_michael' }
  const { shows } = studioSettings({ ...studioDefaults, shows: [show] })
  assert.deepEqual(showAt(shows, 'America/New_York', Date.parse('2026-01-01T03:00Z')), show)
  assert.deepEqual(showAt(shows, 'UTC', Date.parse('2026-01-01T01:59Z')), show)
  assert.equal(showAt(shows, 'UTC', Date.parse('2026-01-01T02:00Z')), null)
  assert.throws(
    () =>
      studioSettings({
        ...studioDefaults,
        shows: [show, { ...show, start: '01:59', end: '04:00' }],
      }),
    /overlap/,
  )
  assert.throws(() => studioSettings({ ...studioDefaults, crossfade: 100 }))
})

test('weather must be recent at airtime and have a measured temperature', () => {
  const current = { time: 5000, temperature_2m: 14.8, weather_code: 0 }
  assert.equal(weatherLine(current, 'C', 5010000).text, 'Clear skies and 15 degrees Celsius.')
  assert.equal(weatherLine(current, 'C', 6800000), null)
  assert.equal(weatherLine(current, 'C', 4999000), null)
  assert.equal(weatherLine({ ...current, temperature_2m: null }, 'C', 5000000), null)
})

test('crossfade ramps both channels together without wrapping signed audio', () => {
  const a = Buffer.alloc(12),
    b = Buffer.alloc(12)
  for (let i = 0; i < 12; i += 2) {
    a.writeInt16LE(-30000, i)
    b.writeInt16LE(30000, i)
  }
  const result = blend(a, b, 0, 8)
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => result.readInt16LE(i * 2)),
    [-30000, -30000, 0, 0, 30000, 30000],
  )
})

test('real decoders overlap the outro with the next song and restore gain after speech', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mix-'))
  const tone = (name, frequency, seconds) => {
    const path = join(dir, name + '.wav')
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${frequency}:duration=${seconds}`,
      path,
    ])
    return path
  }
  const a = tone('a', 440, 3),
    b = tone('b', 880, 3),
    speech = tone('speech', 1100, 1)
  const env = { ICECAST_URL: 'http://127.0.0.1/test.mp3', ICECAST_PASSWORD: 'test' }
  let count = 0
  const stream = new Broadcast(
    env,
    () => {
      count++
      if (count === 1) stream.play(b)
      else stream.stopTrack()
    },
    assert.fail,
  )
  t.after(() => {
    stream.close()
    rmSync(dir, { recursive: true, force: true })
  })
  // Drive the same mixer manually so testing doesn't require an Icecast server.
  stream.clock = setTimeout(() => {}, 30000)
  stream.fadeSeconds = () => (count === 0 ? 1 : 0)
  async function collect() {
    const chunks = []
    for (let i = 0; stream.decoder && i < 4000; i++) {
      const chunk = stream.frame(stream.decoder)
      if (chunk) chunks.push(chunk)
      else await delay(2)
      if (chunk && (count === 0 || stream.fade)) await delay(20)
    }
    assert.equal(stream.decoder, null)
    return Buffer.concat(chunks)
  }
  const level = (data, hz, seconds) => {
    let x = 0,
      y = 0
    for (let i = 0; i < 4410; i++) {
      const sample = data.readInt16LE((Math.round(seconds * 44100) + i) * 4)
      const angle = (2 * Math.PI * i * hz) / 44100
      x += sample * Math.cos(angle)
      y += sample * Math.sin(angle)
    }
    return Math.hypot(x, y) / 4410
  }
  stream.play(a)
  const fade = await collect()
  assert.equal(count, 2)
  assert.ok(fade.length < 5.6 * 176400)
  assert.ok(level(fade, 440, 2.6) > 100 && level(fade, 880, 2.6) > 100)
  stream.play(a, 0, { path: speech, duration: 1 })
  const mix = await collect()
  assert.ok(level(mix, 1100, 0.4) > 500)
  assert.ok(level(mix, 440, 2.2) > 4 * level(mix, 440, 0.4))
})

async function local(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return `http://127.0.0.1:${server.address().port}`
}

test('request page exposes only search results and requires station approval', async (t) => {
  const audience = new Audience()
  const snapshot = {
    enabled: false,
    revision: 10,
    tracks: [{ title: 'Hello <song>', artist: 'World', id: 0, path: '/private/song' }],
  }
  const base = await local(
    t,
    audience.server(() => snapshot),
  )
  assert.equal((await fetch(base)).status, 404)
  snapshot.enabled = true
  assert.equal((await fetch(base + '/state')).status, 404)
  const page = await (await fetch(base + '/?q=hello')).text()
  assert.match(page, /&lt;song&gt;/)
  assert.doesNotMatch(page, /private/)
  const submit = (body) => fetch(base + '/request', { method: 'POST', body })
  assert.equal((await submit('revision=8&id=0')).status, 400)
  assert.equal((await submit('revision=10&id=0')).status, 202)
  assert.equal((await submit('revision=10&id=0')).status, 429)
  const station = new Station(1)
  station.setAuto(false)
  assert.equal(station.queue.length, 0)
  const key = audience.pending[0].key
  audience.moderate(key, true, station)
  assert.equal(station.queue[0].id, 0)
  assert.throws(() => audience.moderate(key, true, station))
  assert.equal(audience.pending.length, 0)
})

test('stats are scoped to the correct mount; Ollama rejects malformed greetings', async (t) => {
  let count = 5
  let line = 'Welcome back!'
  const base = await local(
    t,
    createServer((req, res) => {
      res.end(
        JSON.stringify(
          req.url === '/api/generate'
            ? { response: line, done_reason: 'stop' }
            : {
                icestats: {
                  source: [
                    { listenurl: 'http://radio/other', listeners: 99 },
                    { listenurl: 'http://radio/live', listeners: count },
                  ],
                },
              },
        ),
      )
    }),
  )
  const audience = new Audience()
  const target = new URL('/live', base)
  await audience.measure(target, true)
  count = 2
  await audience.measure(target, true)
  assert.deepEqual(audience.stats, { count: 2, peak: 5 })
  await audience.measure(target, false)
  assert.equal(audience.stats, null)
  assert.equal(await greeting('relaxed', { OLLAMA_URL: base }), line)
  line = 'It is 8:00!'
  assert.equal(await greeting('relaxed', { OLLAMA_URL: base }), '')
})
