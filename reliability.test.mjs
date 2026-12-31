import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  cpSync,
} from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Backups, SilenceWatch, restore, snapshot } from './reliability.mjs'
import { Station } from './station.mjs'
import { studioDefaults, studioSettings } from './studio.mjs'

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'airwave-recovery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('recovery is opt-in for existing stations and validates limits', () => {
  const { resume, fallback, silenceSeconds, skipSilence, backupHours, ...legacy } = studioDefaults
  assert.deepEqual(studioSettings(legacy), studioDefaults)
  for (const bad of [
    { resume: 'true' },
    { silenceSeconds: 1 },
    { backupHours: -2 },
    { backupHours: 1.5 },
  ])
    assert.throws(() => studioSettings({ ...legacy, ...bad }))
})

test('restore uses file identity, preserves duplicates and skips missing tracks', () => {
  const station = new Station(3)
  station.setAuto(false)
  station.setBumpers(1, 3)
  station.select(1)
  station.songsSinceBumper = 2
  for (const id of [2, 0, 3, 0]) station.add(id)
  const old = [{ path: '/a' }, { path: '/b' }, { path: '/c' }, { voiceKey: 'approved' }]
  const saved = snapshot(station, (id) => old[id], true, 12)
  const library = [
    { id: 0, path: '/b', duration: 30 },
    { id: 1, path: '/a' },
    { id: 2, voiceKey: 'approved' },
  ]
  const next = new Station(2)
  next.setAuto(false)
  next.setBumpers(1, 3)
  assert.deepEqual(restore(next, library, saved), { playing: true, offset: 12 })
  assert.equal(next.current, 0)
  assert.equal(next.songsSinceBumper, 2)
  assert.deepEqual(
    next.queue.map((x) => x.id),
    [1, 2, 1],
  )
  assert.equal(new Set(next.queue.map((x) => x.key)).size, 3)
  assert.equal(restore(next, library, { ...saved, current: '/missing' }).offset, 0)
  assert.equal(next.current, 1)
})

test('silence excludes quiet music and pauses, alerts once and caps skips', () => {
  const watch = new SilenceWatch()
  const silent = Buffer.alloc(12)
  const quiet = Buffer.from(silent)
  quiet.writeInt16LE(-12, 10)
  function frames(n, seconds = 5, skip = true, now = 0) {
    let count = 0
    for (let i = 0; i < n; i++) if (watch.observe(silent, seconds, skip, now)) count++
    return count
  }
  assert.equal(frames(249), 0)
  watch.observe(quiet, 5, true)
  assert.equal(frames(249), 0)
  frames(300, 0)
  assert.equal(watch.warning, '')
  assert.equal(frames(300, 5, false), 0)
  assert.match(watch.warning, /Unexpected silence/)
  for (const count of [1, 1, 0]) {
    watch.reset()
    assert.equal(frames(500), count)
  }
  assert.match(watch.warning, /limit/)
  watch.reset()
  assert.equal(frames(250, 5, true, 300001), 1)
})

test('scheduled backups retain seven complete sets with approved audio', async (t) => {
  const dir = temp(t)
  const backups = new Backups(join(dir, 'copies'))
  const track = { path: join(dir, 'sample.wav'), voiceKey: 'saved' }
  writeFileSync(track.path, 'approved')
  const now = 1700000000000
  for (let i = 0; i < 9; i++) await backups.run({ i }, [{ track }], 1, now + i * 3600000)
  const names = await backups.list()
  assert.equal(names.length, 7)
  const latest = join(backups.root, names.at(-1))
  assert.equal(JSON.parse(readFileSync(join(latest, 'station.json'))).i, 8)
  assert.equal(readFileSync(join(latest, '.airwave-voice', 'saved.wav'), 'utf8'), 'approved')
  const restarted = new Backups(backups.root)
  await restarted.run({}, [], 1, now + 8 * 3600000 + 100)
  assert.deepEqual(await restarted.list(), names)
})

test(
  'mpv resumes, survives a missing library, and honors pause and stop after restart',
  { timeout: 50000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'airwave-recovery-'))
    const music = join(dir, 'songs')
    mkdirSync(music)
    const config = join(dir, 'station.json')
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=60',
      join(music, 'a.wav'),
    ])
    cpSync(join(music, 'a.wav'), join(music, 'b.wav'))
    let child, url
    async function close(signal = 'SIGTERM') {
      if (!child) return
      const done = once(child, 'close')
      child.kill(signal)
      await done
      child = null
    }
    t.after(async () => {
      await close()
      rmSync(dir, { recursive: true, force: true })
    })
    async function start(path = config) {
      child = spawn(process.execPath, ['server.mjs'], {
        env: {
          ...process.env,
          AIRWAVE_CONFIG: path,
          AIRWAVE_PASSWORD: '',
          AIRWAVE_TEST_AUDIO: 'null',
          PORT: '0',
          HOST: '127.0.0.1',
          ICECAST_URL: '',
          REQUEST_PORT: '',
          MUSIC_DIR: undefined,
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      const [out] = await once(child.stdout, 'data')
      url = out.toString().trim().split(' ')[1]
    }
    const get = async () => (await fetch(url + '/state')).json()
    const act = async (action, value, id) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, value, id, version: (await get()).revision }),
      })
      assert.equal(r.status, 200, await r.text())
    }
    async function until(predicate, timeout = 5000) {
      const end = Date.now() + timeout
      while (Date.now() < end) {
        const s = await get()
        if (predicate(s)) return s
        await delay(100)
      }
      assert.fail('Playback state did not converge')
    }
    await start()
    await act('load', music)
    await act('auto', false)
    await act('add', null, 1)
    await act('select', null, 0)
    await until((s) => s.position > 0.3)
    await act('studio', { ...studioDefaults, resume: true, fallback: true, backupHours: 1 })
    const first = await until((s) => s.lastBackup > 0)
    await act('pause')
    const paused = await get()
    await close('SIGKILL')
    await start()
    const restored = await get()
    assert.equal(restored.playing, false)
    assert.equal(restored.position, paused.position)
    assert.equal(restored.queue[0].id, 1)
    await act('play')
    await until((s) => s.position > paused.position + 0.1)
    await close()
    renameSync(music, music + '-offline')
    await start()
    await until((s) => s.playing && s.emergency && s.position > 0)
    renameSync(music + '-offline', music)
    const recovered = await until((s) => s.playing && !s.emergency && s.size === 2, 20000)
    assert.equal(recovered.queue[0].id, 1)
    // A track can also disappear between the initial scan and playback.
    renameSync(music, music + '-offline')
    await act('next')
    await until((s) => s.emergency && s.playing)
    await act('pause')
    renameSync(music + '-offline', music)
    assert.equal((await get()).playing, false)
    await act('stop')
    await close()
    await start()
    assert.equal((await get()).playing, false)
    assert.equal((await get()).position, 0)
    await close()
    const fresh = join(dir, 'fresh')
    cpSync(join(dir, '.airwave-backups', `station-${first.lastBackup}`), fresh, { recursive: true })
    await start(join(fresh, 'station.json'))
    await until((s) => s.playing && s.position > 0 && s.queue[0]?.id === 1 && s.lastBackup > 0)
  },
)
