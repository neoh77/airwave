import { writeFileSync, renameSync } from 'node:fs'
import { mkdir, mkdtemp, copyFile, writeFile, rename, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

export function writeSettings(file, data) {
  writeFileSync(file + '.tmp', JSON.stringify(data), { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

// Numeric IDs change when a scan inserts or removes an earlier title.
function identity(track) {
  if (!track) return null
  if (track.voiceKey) return `voice:${track.voiceKey}`
  return track.path || `demo:${track.id}`
}

export function snapshot(station, getTrack, playing, position) {
  const key = (id) => identity(getTrack(id))
  return {
    playing,
    position,
    started: station.started,
    current: key(station.current),
    queue: station.queue.map((item) => ({
      track: key(item.id),
      random: !!item.random,
      ...(item.relaxed && { relaxed: item.relaxed }),
    })),
    history: station.history.map(key),
    songsSinceBumper: station.songsSinceBumper,
  }
}

export function restore(station, library, saved) {
  const ids = new Map(library.map((track) => [identity(track), track.id]))
  station.queue = saved.queue
    .filter((item) => ids.has(item.track))
    .map((item) => ({
      key: ++station.sequence,
      id: ids.get(item.track),
      random: item.random,
      ...(item.relaxed && { relaxed: item.relaxed }),
    }))
  station.history = saved.history.filter((key) => ids.has(key)).map((key) => ids.get(key))
  station.songsSinceBumper = saved.songsSinceBumper
  const found = ids.has(saved.current)
  station.current = ids.get(saved.current) ?? null
  if (!found && saved.current !== null) {
    station.current = station.queue.shift()?.id ?? (station.auto && station.size ? 0 : null)
  }
  station.started = saved.started && station.current !== null
  station.fill()
  const offset =
    found && saved.position >= 0 && saved.position < library[station.current].duration
      ? saved.position
      : 0
  return { offset, playing: saved.playing && station.current !== null }
}

// Observe the outgoing 20 ms stereo frames, including decoder underruns.
// Ignore pauses and intentional gaps; require sustained near-digital silence.
export class SilenceWatch {
  frames = 0
  attempts = []
  warning = ''

  reset() {
    this.frames = 0
    this.warning = ''
  }

  observe(chunk, seconds, recover, now = Date.now()) {
    if (!seconds) return this.reset()
    // Peak threshold about -72 dBFS. Quiet music still resets the timer.
    if (chunk)
      for (let i = 0; i < chunk.length; i += 2) {
        if (Math.abs(chunk.readInt16LE(i)) > 8) return this.reset()
      }
    if (++this.frames !== seconds * 50) return
    this.attempts = this.attempts.filter((time) => now - time < 300000)
    this.warning = `Unexpected silence for ${seconds} seconds.`
    if (!recover) return
    if (this.attempts.length >= 2) {
      this.warning += ' Automatic skip limit reached.'
      return
    }
    this.attempts.push(now)
    return true
  }
}

// Publish only complete snapshots; retain the seven newest. Approved
// station IDs are included, never draft speech, credentials or music.
export class Backups {
  busy = false
  last = 0
  warning = ''

  constructor(root) {
    this.root = root
  }

  async list() {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    return (await readdir(this.root)).filter((name) => /^station-\d{13}$/.test(name)).sort()
  }

  async run(data, approved, hours, now = Date.now()) {
    if (!hours || this.busy || now - this.last < hours * 3600000) return
    this.busy = true
    let temp
    try {
      const previous = await this.list()
      this.last = Number(previous.at(-1)?.slice(8)) || 0
      if (now - this.last < hours * 3600000) return
      temp = await mkdtemp(join(this.root, '.pending-'))
      await writeFile(join(temp, 'station.json'), JSON.stringify(data), { mode: 0o600 })
      await mkdir(join(temp, '.airwave-voice'), { mode: 0o700 })
      for (const { track } of approved) {
        await copyFile(track.path, join(temp, '.airwave-voice', `${track.voiceKey}.wav`))
      }
      await rename(temp, join(this.root, `station-${now}`))
      temp = null
      this.last = now
      this.warning = ''
      for (const name of previous.slice(0, -6)) await rm(join(this.root, name), { recursive: true })
    } catch (e) {
      this.warning = 'Station backup failed. Check storage and permissions.'
      console.warn(this.warning, e.message)
    } finally {
      if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {})
      this.busy = false
    }
  }
}
