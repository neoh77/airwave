import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { defaults } from './presenter.mjs'
import { migrateHosts, voices } from './voice.mjs'

test('only US voices are offered and legacy hosts migrate on startup', () => {
  assert.deepEqual(Object.keys(voices), ['am_michael', 'af_heart', 'af_bella'])
  assert.equal(defaults.voice, 'am_michael')
  const settings = {
    presenter: { voice: 'bm_george' },
    studio: { shows: ['bf_emma', 'bm_lewis', 'af_bella'].map(voice => ({ voice })) },
  }
  migrateHosts(settings)
  assert.equal(settings.presenter.voice, 'am_michael')
  assert.deepEqual(settings.studio.shows.map(show => show.voice), ['af_heart', 'am_michael', 'af_bella'])
})

test(
  'private station IDs require approval and survive rescans and offline restarts',
  { timeout: 20000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'airwave-voice-'))
    const wav = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=1',
      '-ar',
      '24000',
      '-f',
      'wav',
      '-bitexact',
      'pipe:1',
    ])
    // FFmpeg's unseekable pipe leaves placeholder lengths in the header.
    wav.writeUInt32LE(wav.length - 8, 4)
    wav.writeUInt32LE(wav.length - 44, 40)
    writeFileSync(join(dir, 'recorded.wav'), wav)
    const music = mkdtempSync(join(tmpdir(), 'airwave-host-'))
    writeFileSync(join(music, 'First.wav'), wav)
    writeFileSync(join(music, 'Second.wav'), wav)
    let calls = 0
    const worker = createServer((req, res) => {
      calls++
      res.end(wav)
    }).listen(0, '127.0.0.1')
    await once(worker, 'listening')
    const endpoint = `http://127.0.0.1:${worker.address().port}`
    let server, url
    async function start() {
      server = spawn(process.execPath, ['server.mjs'], {
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: '0',
          ICECAST_URL: '',
          MUSIC_DIR: '',
          AIRWAVE_CONFIG: join(dir, 'config'),
          AIRWAVE_PASSWORD: '',
          AIRWAVE_TEST_AUDIO: 'null',
          KOKORO_URL: endpoint,
        },
      })
      const [line] = await once(server.stdout, 'data')
      url = line.toString().trim().split(' ')[1]
    }
    async function stop() {
      if (!server || server.exitCode !== null) return
      const closed = once(server, 'close')
      server.kill()
      await closed
    }
    t.after(async () => {
      await stop()
      worker.close()
      rmSync(dir, { recursive: true, force: true })
      rmSync(music, { recursive: true, force: true })
    })
    await start()
    const get = async (path = '/state') => (await fetch(url + path)).json()
    const post = async (body, route = '/') =>
      fetch(url + route, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ version: (await get()).revision, ...body }),
      })
    const input = { text: 'Airwave test', voice: 'am_michael', speed: 1 }
    assert.equal((await post({ ...input, voice: 'bm_george' }, '/preview')).status, 400)
    const approve = () => post({ ...input, action: 'approveVoice' })
    assert.equal((await approve()).status, 400)
    assert.equal((await post({ ...input, speed: 9 }, '/preview')).status, 400)
    const preview = await post(input, '/preview')
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), wav)
    assert.equal((await get()).bumperCount, 0)
    assert.equal((await approve()).status, 200)
    assert.equal((await approve()).status, 400)
    assert.equal((await post({ action: 'schedule', value: 2 })).status, 200)
    assert.equal((await post({ action: 'loadBumpers', value: dir })).status, 200)
    assert.equal((await get()).bumperCount, 2)
    assert.equal((await post({ action: 'loadBumpers', value: '' })).status, 200)
    assert.equal(calls, 1)
    // Run an actual local show. The last queued song is reserved during
    // speech even when switching off Auto DJ empties the remaining queue.
    assert.equal((await post({ action: 'load', value: music })).status, 200)
    assert.equal(
      (
        await post({
          action: 'presenter',
          value: { ...defaults, enabled: true, every: 1, time: false },
        })
      ).status,
      200,
    )
    await post({ action: 'play' })
    const playing = await get()
    assert.equal((await post({ action: 'announcerDescription', value: 'Dry wit.' })).status, 200)
    const updated = await get()
    assert.equal(updated.playing, true)
    assert.equal(updated.revision, playing.revision)
    assert.deepEqual(updated.queue, playing.queue)
    async function until(predicate) {
      for (let i = 0; i < 80; i++) {
        const state = await get()
        assert.equal(state.error, '')
        if (predicate(state)) return state
        await delay(50)
      }
      assert.fail('Presenter transition timed out')
    }
    const live = await until((s) => s.presenter.live)
    assert.match(live.presenter.live.text, /First.+Second/)
    assert.equal(live.current, 1)
    await post({ action: 'auto', value: false })
    await until((s) => !s.presenter.live && s.playing && s.current === 1)
    assert.equal((await get()).songsSinceBumper, 1)
    assert.equal(calls, 2)
    worker.close()
    await stop()
    await start()
    assert.equal((await get()).bumperEvery, 2)
    assert.equal((await get()).presenter.config.enabled, true)
    assert.equal((await get()).presenter.description, 'Dry wit.')
    const [clip] = await get('/bumpers')
    assert.equal(clip.title, input.text)
    assert.equal(clip.duration, 1)
    assert.equal((await post(input, '/preview')).headers.get('X-Voice-Cache'), 'hit')
    assert.equal((await post({ ...input, text: 'new' }, '/preview')).status, 400)
    assert.equal((await get()).bumperCount, 1)
    assert.equal((await post({ action: 'removeVoice', key: clip.voiceKey })).status, 200)
    assert.equal((await get()).bumperEvery, 0)
    assert.deepEqual(await get('/bumpers'), [])
  },
)
