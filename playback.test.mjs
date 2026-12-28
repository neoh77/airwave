import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

test(
  'scan nested files, play, pause, resume and advance on end of file',
  { timeout: 15000 },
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
        join(dir, name),
      ])
    }
    const server = spawn(process.execPath, ['server.mjs', music], {
      env: {
        ...process.env,
        PORT: '0',
        HOST: '127.0.0.1',
        AIRWAVE_TEST_AUDIO: 'null',
        AIRWAVE_CONFIG: join(dir, 'config'),
        AIRWAVE_PASSWORD: '',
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
    const act = async (action, value) => {
      const { revision } = await get('/state')
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, value, version: revision }),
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
    await act('schedule', 1)
    await act('play')
    await until((s) => s.position > 0)
    await act('pause')
    assert.equal((await get('/state')).playing, false)
    await act('play')
    await until((s) => s.current === 2 && s.position > 0)
    await until((s) => s.current === 1 && s.position > 0)
    await act('auto', false)
    await until((s) => s.current === null && !s.playing)
  },
)
