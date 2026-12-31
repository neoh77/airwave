import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'node:net'

for (const streaming of [false, true])
  test(
    `${streaming ? 'Icecast' : 'mpv'}: scan, play, pause, resume and advance on end of file`,
    { timeout: 20000 },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'airwave-test-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      const music = join(dir, 'music')
      const bumpers = join(dir, 'bumpers')
      mkdirSync(join(music, 'nested'), { recursive: true })
      mkdirSync(join(bumpers, 'nested'), { recursive: true })
      for (const name of [
        'music/nested/first.flac',
        'music/second.mp3',
        'bumpers/nested/ident.wav',
      ]) {
        execFileSync('ffmpeg', [
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'sine=duration=1.5',
          '-metadata',
          'genre=Jazz',
          '-metadata',
          'date=1995',
          join(dir, name),
        ])
      }
      let source,
        connections = 0
      const audio = []
      let mount = ''
      if (streaming) {
        // Icecast 2.4 accepts a continuous, unchunked PUT body.
        const ice = createServer((socket) => {
          source = socket
          connections++
          socket.on('error', () => {})
          let headers = ''
          socket.on('data', (data) => {
            if (headers === null) return audio.push(data)
            headers += data.toString()
            if (!headers.includes('\r\n\r\n')) return
            assert.match(headers, /^PUT \/radio.mp3 HTTP/)
            assert.ok(headers.includes(Buffer.from('source:test-password').toString('base64')))
            assert.doesNotMatch(headers, /chunked/i)
            headers = null
            socket.write('HTTP/1.1 100 Continue\r\n\r\nHTTP/1.0 200 OK\r\n\r\n')
          })
        })
        ice.listen(0, '127.0.0.1')
        await once(ice, 'listening')
        mount = `http://127.0.0.1:${ice.address().port}/radio.mp3`
        t.after(() => {
          source?.destroy()
          ice.close()
        })
      }
      const server = spawn(process.execPath, ['server.mjs', music], {
        env: {
          ...process.env,
          PORT: '0',
          HOST: '127.0.0.1',
          AIRWAVE_TEST_AUDIO: 'null',
          AIRWAVE_CONFIG: join(dir, 'config'),
          AIRWAVE_PASSWORD: '',
          ICECAST_URL: mount,
          ICECAST_LISTEN_URL: mount,
          ICECAST_PASSWORD: 'test-password',
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      t.after(async () => {
        if (server.exitCode === null) {
          const closed = once(server, 'close')
          server.kill()
          await closed
        }
      })
      const [output] = await once(server.stdout, 'data')
      const url = output.toString().trim().split(' ')[1]
      const get = async (path) => (await fetch(url + path)).json()
      const act = async (action, value, id, key) => {
        const { revision } = await get('/state')
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, value, id, key, version: revision }),
        })
        assert.equal(response.status, 200)
      }
      async function until(predicate) {
        for (let i = 0; i < 80; i++) {
          const state = await get('/state')
          assert.equal(state.error, '')
          if (predicate(state)) return
          await delay(50)
        }
        assert.fail('Timed out waiting for player state')
      }
      assert.deepEqual(
        (await get('/library')).map((t) => t.title),
        ['first', 'second'],
      )
      await act('loadBumpers', bumpers)
      assert.deepEqual(
        (await get('/bumpers')).map((t) => t.title),
        ['ident'],
      )
      assert.equal((await get('/library')).length, 2)
      assert.equal((await get('/library'))[0].genre, 'Jazz')
      const rule = { name: 'Jazz', genre: 'jazz', decade: 1990, rating: 4, before: '' }
      await act('annotate', { cue: 0.5, rating: 5 }, 1)
      await act('playlist', rule)
      assert.deepEqual((await get('/programming')).playlists, [rule])
      await act('queuePlaylist', rule)
      assert.equal((await get('/state')).queue[0].id, 1)
      await act('remove', undefined, undefined, (await get('/state')).queue[0].key)
      const { programming } = await get('/programming')
      await act('programming', { ...programming, normalize: true })
      await until((s) => s.analysis === 'Analyzed 3/3 · 0 unavailable')
      assert.ok((await get('/programming')).songs.every((song) => Number.isFinite(song.lufs)))
      await act('schedule', 1)
      await act('play')
      await until((s) => s.position > 0)
      if (streaming) {
        await act('add', undefined, 0)
        await act('next')
        await until((s) => s.current === 0 && s.position > 0)
        assert.equal((await get('/state')).songsSinceBumper, 0)
      }
      await act('pause')
      assert.equal((await get('/state')).playing, false)
      if (streaming) {
        await act('seek', 0.4)
        await delay(120)
        const paused = await get('/state')
        assert.equal(paused.position, 0.4)
        assert.equal(paused.stream.url, mount)
        assert.ok(!JSON.stringify(paused).includes('test-password'))
      }
      await act('play')
      await until((s) => s.current === 2 && s.position > 0)
      await until((s) => s.current === 1 && s.position > 0)
      await act('auto', false)
      await until((s) => s.current === null && !s.playing)
      if (streaming) {
        assert.equal(connections, 1)
        const samples = execFileSync(
          'ffmpeg',
          ['-loglevel', 'error', '-f', 'mp3', '-i', 'pipe:0', '-ac', '1', '-f', 's16le', 'pipe:1'],
          { input: Buffer.concat(audio) },
        )
        assert.ok(samples.length > 3 * 44100 * 2)
        assert.ok(samples.some((byte) => byte !== 0))
        source.destroy()
        await until((s) => s.stream.status === 'Retrying')
        await until((s) => s.stream.status === 'Connected')
        assert.equal(connections, 2)
      }
    },
  )
