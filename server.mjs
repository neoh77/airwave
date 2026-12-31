import http from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { opendir, realpath, access, stat } from 'node:fs/promises'
import { tmpdir, homedir, networkInterfaces } from 'node:os'
import { join, resolve, basename, extname, dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { parseFile, selectCover } from 'music-metadata'
import { demos, render } from './demo.mjs'
import { Station } from './station.mjs'
import { Analyzer, measureAudio } from './analysis.mjs'
import {
  defaults,
  options,
  annotation,
  playlist,
  matches,
  choose,
  gain,
  fits,
} from './programming.mjs'
import { Broadcast } from './stream.mjs'
import { VoiceCache, voices, migrateHosts } from './voice.mjs'
import { Presenter } from './presenter.mjs'
import { showAt, studioSettings, studioDefaults } from './studio.mjs'
import { Audience } from './audience.mjs'
import { installed } from './scripts.mjs'
import { Backups, SilenceWatch, snapshot, restore, writeSettings } from './reliability.mjs'

const broadcast = process.env.ICECAST_URL ? new Broadcast(process.env, finish, failed) : null

const temp = mkdtempSync(join(tmpdir(), 'airwave-'))
const config = process.env.AIRWAVE_CONFIG || '.airwave.json'
const password = process.env.AIRWAVE_PASSWORD
const settings = existsSync(config) ? JSON.parse(readFileSync(config)) : {}
const analyzer = new Analyzer()
let programming = settings.programming ?? defaults
const notes = settings.notes ?? {}
let playlists = settings.playlists ?? []
const identity = (track) => track.path || `demo:${track.id}`
const info = (track) => notes[identity(track)] ?? {}
const needsAnalysis = (p) => p.intelligent || p.intros || p.normalize
function analyze() {
  analyzer.start(config + '.analysis', [...tracks, ...bumpers], needsAnalysis(programming), () => {
    if (programming.intelligent && !station.started && restoredOffset === null && !playing)
      station.replan()
  })
}
function plan() {
  const { intelligent, song, artist, album } = programming
  const active = intelligent || song || artist || album
  if (!active && !station.choose) return
  station.choose = active ? (s) => choose(s, tracks, analyzer.results, programming) : null
  station.replan()
}
const backups = new Backups(resolve(dirname(config), '.airwave-backups'))
const silence = new SilenceWatch()
migrateHosts(settings)
const voiceCache = new VoiceCache(
  resolve(dirname(config), '.airwave-voice'),
  process.env.KOKORO_URL,
)
const presenter = new Presenter(settings.presenter, voiceCache, join(temp, 'presenter.wav'))
presenter.measureGain = (path) =>
  programming.normalize
    ? measureAudio(path)
        .then(gain)
        .catch(() => 0)
    : 0
presenter.studio = studioSettings(settings.studio ?? studioDefaults)
presenter.setDescription(settings.announcerDescription ?? '')
const audience = new Audience()
const requestPort = Number(process.env.REQUEST_PORT || 0)
function measure() {
  if (broadcast) void audience.measure(broadcast.target, presenter.studio.stats)
}
setInterval(measure, 10000).unref()
measure()
const approved = new Map()
for (const input of settings.stationIds ?? []) {
  try {
    const { track } = await voiceCache.clip(input)
    approved.set(track.voiceKey, { input, track })
  } catch (e) {
    console.warn('Skipping unavailable station ID:', e.message)
  }
}
let folder = process.argv[2] ?? process.env.MUSIC_DIR ?? settings.folder ?? ''
let bumperFolder = settings.bumperFolder ?? ''
let bumpers = []
let bumperWarning = ''
function getTrack(id) {
  if (!Number.isInteger(id)) return
  return id < tracks.length ? tracks[id] : bumpers[id - tracks.length]
}
let volume = settings.volume ?? 70,
  station = new Station(0),
  tracks = [],
  revision = Date.now(),
  scanning = false
let player,
  playing = false,
  position = 0,
  error = ''
let emergency = null,
  backupIndex = 0,
  pending = null,
  restoredOffset = null
let storageWarning = '',
  lastSkip = 0
function playbackPosition() {
  return restoredOffset ?? broadcast?.position ?? position
}
function stateFile(includePlayback = presenter.studio.resume) {
  const offset = presenter.live && !presenter.live.mixed ? 0 : playbackPosition()
  const playback = pending
    ? { ...pending, playing: emergency ? playing : pending.playing }
    : snapshot(station, getTrack, playing, emergency ? emergency.offset : offset)
  return {
    folder,
    programming,
    notes,
    playlists,
    bumperFolder,
    presenter: presenter.config,
    announcerDescription: presenter.description,
    studio: presenter.studio,
    stationIds: [...approved.values()].map(({ input }) => input),
    bumperEvery: settings.bumperEvery ?? 0,
    volume,
    auto: pending ? (settings.auto ?? true) : station.auto,
    playback: includePlayback ? playback : undefined,
  }
}
function save() {
  writeSettings(config, stateFile())
  storageWarning = ''
}
function checkpoint() {
  if (!presenter.studio.resume) return
  try {
    save()
  } catch (e) {
    storageWarning = 'Playback checkpoint failed. Check storage and permissions.'
    console.warn(storageWarning, e.message)
  }
}
function scheduledBackup() {
  if (presenter.studio.backupHours)
    void backups.run(stateFile(true), [...approved.values()], presenter.studio.backupHours)
}
async function scan(dir, list) {
  for await (const file of await opendir(dir)) {
    if (file.name.startsWith('.')) continue
    const path = join(dir, file.name)
    if (file.isDirectory()) {
      await scan(path, list).catch((e) => console.warn(e.message))
    } else if (
      file.isFile() &&
      /\.(mp3|flac|ogg|opus|m4a|aac|wav|aif[f]?|wma|alac|ape|wv)$/i.test(path)
    ) {
      try {
        const { common, format } = await parseFile(path, { duration: true })
        list.push({
          path,
          hasCover: !!common.picture?.length,
          title: common.title || basename(path, extname(path)),
          artist: common.artist || 'Unknown artist',
          album: common.album || 'Unknown album',
          genre: common.genres?.[0] || '',
          year: common.year,
          duration: format.duration || 0,
        })
      } catch (e) {
        console.warn('Skipping', path, e.message)
      }
    }
  }
}
async function load(input, isBumper = false, recovering = null) {
  if (scanning) throw Error('A scan is already running.')
  scanning = true
  try {
    let dir = input ? resolve(input.replace(/^~(?=\/|$)/, homedir())) : ''
    const list = dir || isBumper ? [] : demos
    if (dir) {
      try {
        dir = await realpath(dir)
      } catch {
        throw Error('Cannot open this folder on the station computer.')
      }
      const other = isBumper ? folder : bumperFolder
      if ([voiceCache.dir, backups.root].some((root) => join(dir, '/').startsWith(join(root, '/'))))
        throw Error('Private previews cannot be scanned as a library.')
      if (
        other &&
        (join(dir, '/').startsWith(join(other, '/')) || join(other, '/').startsWith(join(dir, '/')))
      )
        throw Error('Choose separate music and bumper folders. Neither can be inside the other.')
      try {
        await scan(dir, list)
      } catch {
        throw Error('Cannot read this folder. Check its permissions.')
      }
      if (!list.length) throw Error('No readable audio files found in that folder.')
      list.sort((a, b) => a.title.localeCompare(b.title))
      list.forEach((x, id) => {
        x.id = isBumper ? tracks.length + id : id
        if (isBumper) x.bumper = true
      })
    }
    if (isBumper) {
      for (const { track } of approved.values()) list.push(track)
      station.setBumpers(list.length, list.length ? (settings.bumperEvery ?? 0) : 0)
      list.forEach((track, i) => (track.id = tracks.length + i))
      bumperFolder = dir
      bumpers = list
      bumperWarning = ''
      settings.bumperEvery = station.bumperEvery
      analyze()
      revision++
      return
    }
    if (recovering && (recovering !== emergency || !playing)) return false
    stop()
    pending = null
    presenter.reset()
    tracks = list
    audience.pending = []
    folder = dir
    revision++
    station = new Station(tracks.length)
    station.setAuto(settings.auto ?? true)
    analyze()
    plan()
    bumpers.forEach((track, index) => (track.id = tracks.length + index))
    if (bumpers.length) station.setBumpers(bumpers.length, settings.bumperEvery ?? 0)
    error = ''
    return true
  } finally {
    scanning = false
  }
}
function send(...command) {
  player?.stdio[3].write(JSON.stringify({ command }) + '\n')
}
function stop() {
  emergency = null
  restoredOffset = null
  silence.reset()
  presenter.job = null
  presenter.live = null
  broadcast?.stopTrack()
  player?.kill()
  player = null
  playing = false
  position = 0
}
function prepare() {
  if (emergency) return
  if (presenter.live?.mixed && broadcast.position >= presenter.live.duration) presenter.live = null
  if (playing && !presenter.live && presenter.config.enabled)
    void presenter.prepare(station, tracks, broadcast?.position ?? position)
}
setInterval(prepare, 500).unref()

if (broadcast) {
  broadcast.onFrame = (active, chunk) => {
    const { silenceSeconds, skipSilence } = presenter.studio
    const recover =
      skipSilence && (station.queue.length > 0 || (presenter.studio.fallback && folder))
    const skip = silence.observe(chunk, active && playing ? silenceSeconds : 0, recover)
    if (silence.frames === silenceSeconds * 50 && silenceSeconds) console.warn(silence.warning)
    if (!skip) return
    lastSkip = Date.now()
    if (emergency || !station.queue.length) playBackup()
    else {
      if (!presenter.live || presenter.live.mixed) station.next()
      start()
    }
  }
  broadcast.onMixEnd = () => {
    presenter.live = null
  }
  broadcast.fadeSeconds = () => {
    const seconds = presenter.studio.crossfade
    const current = tracks[station.current]
    const next = tracks[station.queue[0]?.id]
    if (
      emergency ||
      !seconds ||
      presenter.live ||
      presenter.eligible(station) ||
      !current ||
      !next ||
      current.duration < seconds * 2 ||
      next.duration < seconds * 2 ||
      (station.bumperEvery && station.songsSinceBumper + 1 >= station.bumperEvery)
    )
      return 0
    return seconds
  }
}

// Keep the primary queue intact while playing the bundled local playlist.
// No library rescan or network request runs on the audio clock.
function playBackup(offset = emergency?.offset ?? playbackPosition()) {
  const track = demos[backupIndex++ % demos.length]
  const backup = { track, offset, failedVersion: emergency?.failedVersion }
  const path = getTrack(station.current)?.path
  // A readable file can still fail to decode. Don't keep cutting away from
  // emergency audio to retry the same bad file until it has been replaced.
  if (!emergency && path) {
    backup.failedVersion = stat(path)
      .then((file) => file.mtimeMs)
      .catch(() => null)
  }
  start(null, 0, backup)
}
async function retryLibrary() {
  if (!emergency || !playing || scanning) return
  const active = emergency
  if (!tracks.length) {
    const saved = pending
    try {
      if (!(await load(folder, false, active))) return
    } catch {
      return
    }
    if (saved) restorePlayback({ ...saved, playing: true })
    else start()
  } else {
    const song = getTrack(station.current)
    if (!song?.path) return
    const modified = await stat(song.path)
      .then((file) => file.mtimeMs)
      .catch(() => null)
    const advance = modified === null || modified === (await active.failedVersion)
    if (advance) {
      const entry = station.queue[0]
      const next = getTrack(entry?.id)
      if (!next?.path || next.bumper) return
      try {
        await access(next.path)
      } catch {
        return
      }
      if (station.queue[0] !== entry || next.path === song.path) return
    }
    if (emergency !== active || !playing || scanning) return
    if (advance) station.next()
    start(null, advance ? 0 : active.offset)
  }
}
function failed(message) {
  if (presenter.live) return start()
  if (
    !emergency &&
    playing &&
    folder &&
    presenter.studio.fallback &&
    station.current !== null &&
    station.current < station.size
  ) {
    console.warn(message, 'Switching to the emergency playlist.')
    playBackup()
    return
  }
  stop()
  error = message
  checkpoint()
}
function finish() {
  if (emergency) return playBackup()
  // Reserve the actual next song before going on mic. Queue edits during
  // the break apply after that song, and speech never counts as a song.
  if (presenter.live?.mixed) presenter.live = null
  if (presenter.live) return start()
  const clip = presenter.finish(station)
  station.finish()
  start(clip)
}
function start(clip = null, offset = 0, backup = null) {
  stop()
  emergency = backup
  error = ''
  presenter.live = clip
  const song = backup?.track ?? getTrack(station.current)
  if (
    clip &&
    broadcast &&
    presenter.studio.duck &&
    song.duration > clip.duration + 1 &&
    (!programming.intros || fits(clip.duration, info(song), analyzer.results.get(song.path)))
  )
    clip.mixed = true
  const track = clip && !clip.mixed ? clip : song
  if (!track) return checkpoint()
  station.started = true
  const path = track.path || join(temp, `${track.id}.wav`)
  if (!track.path && !existsSync(path)) {
    try {
      render(track, path)
    } catch {
      stop()
      error = 'Unable to prepare local audio. Check temporary storage.'
      checkpoint()
      return
    }
  }
  if (!backup && track === song && station.current < tracks.length) {
    notes[identity(song)] = { ...info(song), played: Date.now() }
    if (!presenter.studio.resume) {
      try {
        save()
      } catch {
        storageWarning = 'Could not save play history.'
      }
    }
  }
  const db = programming.normalize ? (track.gain ?? gain(analyzer.results.get(path))) : 0
  if (broadcast) {
    broadcast.play(path, offset, clip?.mixed ? clip : null, db)
    playing = true
    checkpoint()
    prepare()
    return
  }
  const child = (player = spawn(
    'mpv',
    [
      '--no-config',
      '--no-video',
      '--no-terminal',
      '--audio-display=no',
      '--input-ipc-client=fd://3',
      `--volume=${volume}`,
      ...(db ? [`--af=lavfi=[volume=${db}dB]`] : []),
      `--start=${offset}`,
      ...(process.env.AIRWAVE_TEST_AUDIO === 'null' ? ['--ao=null'] : []),
      '--',
      path,
    ],
    { stdio: ['ignore', 'ignore', 'inherit', 'pipe'] },
  ))
  playing = true
  position = offset
  checkpoint()
  prepare()
  child.stdio[3].on('error', () => {})
  const lines = createInterface({ input: child.stdio[3] })
  lines.on('error', () => {})
  lines.on('line', (line) => {
    if (child !== player) return
    const msg = JSON.parse(line)
    if (msg.name === 'time-pos' && typeof msg.data === 'number') {
      position = msg.data
      // mpv may report its final pause position after the command checkpoint.
      if (!playing) checkpoint()
    }
    if (msg.name === 'duration' && msg.data) track.duration = msg.data
  })
  send('observe_property', 1, 'time-pos')
  send('observe_property', 2, 'duration')
  child.on('error', () => {
    if (player === child) {
      stop()
      error = 'Could not launch mpv. Check that it is installed.'
    }
  })
  child.on('close', (code) => {
    if (player !== child) return
    if (code !== 0) {
      failed('Playback failed. Check the file and the station’s audio output.')
      return
    }
    finish()
  })
}
function restorePlayback(saved) {
  const result = restore(station, [...tracks, ...bumpers], saved)
  if (result.playing) start(null, result.offset)
  else restoredOffset = result.offset
}
function action({ action, id, value, key, version }) {
  if (version !== revision) throw Error('Library changed. Please try again.')
  if (['add', 'select'].includes(action) && (!Number.isInteger(id) || !getTrack(id)))
    throw Error('Unknown track')
  switch (action) {
    case 'programming': {
      const previous = programming
      programming = options(value)
      presenter.job = null
      if (needsAnalysis(previous) !== needsAnalysis(programming)) analyze()
      if (
        ['intelligent', 'artist', 'album', 'song'].some((key) => previous[key] !== programming[key])
      )
        plan()
      save()
      break
    }
    case 'annotate': {
      const track = tracks[id]
      if (!Number.isInteger(id) || !track) throw Error('Choose a song.')
      notes[identity(track)] = { ...info(track), ...annotation(value, track.duration) }
      save()
      break
    }
    case 'playlist':
    case 'deletePlaylist': {
      const rule = playlist(value)
      playlists = playlists.filter((p) => p.name !== rule.name)
      if (action === 'playlist') playlists.push(rule)
      save()
      break
    }
    case 'queuePlaylist': {
      const rule = playlist(value)
      const songs = tracks.filter((t) => matches(t, info(t), rule))
      if (!songs.length) throw Error('No matching tracks.')
      station.queue = station.queue.filter((x) => !x.random)
      for (const t of songs) station.queue.push({ id: t.id, key: ++station.sequence })
      station.fill()
      break
    }
    case 'play':
      if (!tracks.length && folder && presenter.studio.fallback && !emergency) {
        playBackup()
        break
      }
      if (player || broadcast?.decoder) {
        if (broadcast) broadcast.paused = false
        send('set_property', 'pause', false)
        playing = true
      } else {
        if (
          station.current === null ||
          (!station.started && station.queue[0] && !station.queue[0].random)
        )
          station.next()
        start(null, restoredOffset ?? 0)
      }
      break
    case 'pause':
      if (broadcast) broadcast.paused = true
      send('set_property', 'pause', true)
      playing = false
      silence.reset()
      if (pending) pending.playing = false
      break
    case 'stop':
      stop()
      station.started = false
      lastSkip = 0
      if (pending) Object.assign(pending, { playing: false, started: false, position: 0 })
      break
    case 'select':
      station.select(id)
      start()
      break
    case 'next':
      if (emergency) {
        playBackup()
        break
      }
      if (presenter.live?.mixed) {
        broadcast.play(broadcast.path, broadcast.position)
        presenter.live = null
        playing = true
        break
      }
      if (!presenter.live) station.next()
      start()
      break
    case 'previous':
      station.previous()
      start()
      break
    case 'add':
      station.add(id)
      break
    case 'remove':
    case 'promote':
      station.edit(key, action)
      break
    case 'jump': {
      const target = station.edit(key, action)
      if (target !== undefined) {
        station.select(target)
        start()
      }
      break
    }
    case 'auto':
      station.setAuto((settings.auto = !!value))
      save()
      break
    case 'schedule':
      station.schedule(value)
      settings.bumperEvery = value
      save()
      break
    case 'announcerDescription':
      presenter.setDescription(value)
      save()
      break
    case 'presenter':
      if (!voiceCache.url && value.enabled)
        throw Error('Configure Kokoro before enabling the presenter.')
      presenter.configure(value)
      save()
      break
    case 'studio': {
      const studio = studioSettings(value)
      if (studio.requests && !requestPort)
        throw Error('Set REQUEST_PORT to enable listener requests.')
      if (studio.mode !== 'template' && !process.env.OLLAMA_URL)
        throw Error('Set OLLAMA_URL to use local scripts.')
      if (!studio.requests) audience.pending = []
      presenter.job = null
      presenter.studio = studio
      silence.reset()
      lastSkip = 0
      if (!studio.backupHours) backups.warning = ''
      if (!studio.fallback && emergency) {
        stop()
        if (pending) pending.playing = false
      }
      measure()
      save()
      scheduledBackup()
      break
    }
    case 'acceptRequest':
    case 'declineRequest':
      audience.moderate(key, action === 'acceptRequest', station)
      break
    case 'volume':
      if (broadcast) break
      if (!Number.isFinite(value)) break
      volume = Math.min(100, Math.max(0, value))
      send('set_property', 'volume', volume)
      save()
      break
    case 'seek':
      if (!Number.isFinite(value) || value < 0) break
      if (restoredOffset !== null) {
        restoredOffset = Math.min(value, getTrack(station.current)?.duration || 0)
        break
      }
      if (broadcast?.decoder) {
        if (presenter.live?.mixed) presenter.live = null
        broadcast.play(
          broadcast.path,
          Math.min(
            value,
            (emergency?.track || presenter.live || getTrack(station.current)).duration || value,
          ),
        )
        broadcast.paused = !playing
      } else send('seek', value, 'absolute+exact')
      break
    default:
      throw Error('Unknown command')
  }
  prepare()
}
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  [
    '/font.woff2',
    ['node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'font/woff2'],
  ],
])
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; media-src blob:" +
      (broadcast ? ` ${broadcast.listener.origin}` : ''),
  )
  function reply(data, type = 'application/json', status = 200) {
    res.writeHead(status, { 'Content-Type': type })
    res.end(type === 'application/json' ? JSON.stringify(data) : data)
  }
  try {
    if (
      password &&
      req.headers.authorization !== `Basic ${Buffer.from(`radio:${password}`).toString('base64')}`
    ) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Airwave", charset="UTF-8"')
      return reply({}, undefined, 401)
    }
    const url = new URL(req.url, 'http://localhost')
    const route = url.pathname
    if (req.method === 'POST') {
      if (
        req.headers['content-type'] !== 'application/json' ||
        (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)
      )
        return reply({}, undefined, 403)
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 8192) throw Error('Request too long')
      }
      const body = JSON.parse(raw)
      if (body.action === 'previewPlaylist') {
        if (body.version !== revision) throw Error('Library changed. Reopen programming.')
        const rule = playlist(body.value)
        return reply(tracks.filter((t) => matches(t, info(t), rule)).map((t) => t.id))
      }
      if (route === '/break-preview') {
        const studio = studioSettings(body.value)
        const show = body.shift === -1 ? null : studio.shows[body.shift]
        if (body.shift !== -1 && !show) throw Error('Choose a presenter.')
        return reply(
          await presenter.preview(
            studio,
            tracks[station.current],
            tracks[station.queue[0]?.id],
            show,
          ),
        )
      }
      if (route === '/preview') {
        const { wav, cached } = await voiceCache.clip(body, approved)
        res.setHeader('X-Voice-Cache', cached ? 'hit' : 'miss')
        return reply(wav, 'audio/wav')
      }
      if (body.action === 'approveVoice') {
        if (voiceCache.busy) throw Error('Wait for the current preview to finish.')
        const { text, voice, speed } = body
        const input = { text, voice, speed }
        const { track } = await voiceCache.clip(input)
        if (scanning || voiceCache.busy || body.version !== revision)
          throw Error('Library changed. Please try again.')
        if (approved.has(track.voiceKey)) throw Error('Already in Bumpers.')
        approved.set(track.voiceKey, { input, track })
        track.id = tracks.length + bumpers.length
        station.bumperCount = bumpers.push(track)
        analyze()
        revision++
        save()
      } else if (body.action === 'removeVoice') {
        if (scanning || body.version !== revision || !approved.has(body.key))
          throw Error('Library changed. Please try again.')
        const remaining = bumpers.filter((track) => track.voiceKey !== body.key)
        station.setBumpers(remaining.length, remaining.length ? station.bumperEvery : 0)
        settings.bumperEvery = station.bumperEvery
        approved.delete(body.key)
        bumpers = remaining
        analyze()
        bumpers.forEach((track, i) => (track.id = tracks.length + i))
        revision++
        save()
      } else if (body.action === 'load' || body.action === 'loadBumpers') {
        await load(body.value.trim(), body.action === 'loadBumpers')
        save()
      } else action(body)
      checkpoint()
      return reply({})
    }
    if (route === '/models') return reply(await installed())
    if (route === '/programming')
      return reply({
        revision,
        programming,
        playlists,
        songs: tracks.map((t) => ({ ...info(t), ...analyzer.results.get(t.path) })),
      })
    if (route === '/state')
      return reply({
        revision,
        analysis: analyzer.status,
        folder,
        bumperFolder,
        bumperWarning,
        studio: presenter.studio,
        show: showAt(presenter.studio.shows, presenter.config.timezone, Date.now()),
        requests: audience.pending,
        requestPort: Number(process.env.REQUEST_PUBLIC_PORT || requestPort),
        listeners: presenter.studio.stats ? audience.stats : null,
        ollamaAvailable: !!process.env.OLLAMA_URL,
        voices: voiceCache.url || approved.size || presenter.config.enabled ? voices : null,
        presenter: {
          description: presenter.description,
          available: !!voiceCache.url,
          config: presenter.config,
          remaining: Math.max(1, presenter.config.every - presenter.completed),
          status: presenter.job?.status || presenter.notice,
          activity: emergency
            ? { stage: 'idle', message: 'Presenter suspended during emergency playback' }
            : presenter.activity(station, playing),
          live: presenter.live && {
            name: presenter.live.name,
            text: presenter.live.text,
            mixed: !!presenter.live.mixed,
            duration: presenter.live.duration,
          },
        },
        scanning,
        playing,
        position: playbackPosition(),
        emergency: emergency?.track ?? null,
        lastBackup: backups.last,
        recovery: [
          storageWarning,
          backups.warning,
          silence.warning,
          emergency
            ? 'Emergency playlist active. Checking the primary library every 15 seconds.'
            : Date.now() - lastSkip < 60000
              ? 'Skipped unexpected silence.'
              : '',
        ]
          .filter(Boolean)
          .join(' '),
        stream: broadcast && {
          url: broadcast.listener.href,
          status: broadcast.status,
          warning: broadcast.warning,
        },
        volume,
        error,
        ...station,
      })
    if (route === '/library') return reply(tracks.map(({ path, ...info }) => info))
    if (route === '/bumpers')
      return reply(
        bumpers.map(({ path, ...info }) => ({
          ...info,
          script: approved.get(info.voiceKey)?.input,
        })),
      )
    if (route === '/cover' || route.startsWith('/icons/') || route === '/font.woff2')
      res.setHeader('Cache-Control', 'private, max-age=300')
    if (route === '/cover') {
      const path = getTrack(Number(url.searchParams.get('id')))?.path
      if (path) {
        const cover = selectCover((await parseFile(path)).common.picture)
        if (cover && /^image\/(jpeg|png|webp)$/i.test(cover.format))
          return reply(cover.data, cover.format)
      }
      return reply('', 'text/plain', 404)
    }
    if (/^\/icons\/[a-z0-9-]+\.svg$/.test(route))
      return reply(readFileSync('node_modules/lucide-static' + route), 'image/svg+xml')
    if (assets.has(route)) {
      const [file, type] = assets.get(route)
      return reply(readFileSync(file), type)
    }
    reply({}, undefined, 404)
  } catch (e) {
    reply({ error: e.message }, undefined, 400)
  }
})
try {
  await load(folder)
} catch (e) {
  error = e.message
}
if (bumperFolder || approved.size) {
  try {
    await load(bumperFolder, true)
  } catch (e) {
    if (approved.size) {
      await load('', true)
      bumperFolder = settings.bumperFolder
    }
    bumperWarning = `Bumper folder disabled: ${e.message}`
  }
}
if (presenter.studio.resume && settings.playback && folder === settings.folder) {
  if (tracks.length) restorePlayback(settings.playback)
  else {
    pending = settings.playback
    if (pending.playing && presenter.studio.fallback) playBackup(pending.position)
  }
}
setInterval(() => {
  if (playing) checkpoint()
}, 5000).unref()
setInterval(retryLibrary, 15000).unref()
setInterval(scheduledBackup, 60000).unref()
scheduledBackup()
const host = process.env.HOST || '0.0.0.0'
if (requestPort) {
  const requests = audience.server(() => ({ enabled: presenter.studio.requests, tracks, revision }))
  requests.on('error', (e) => console.warn('Listener requests unavailable:', e.message))
  requests.listen(requestPort, process.env.REQUEST_HOST || host)
}
server.listen(Number(process.env.PORT || 3000), host, () => {
  const port = server.address().port
  console.log(`Airwave: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`)
  console.error(
    broadcast ? `Icecast listener URL: ${broadcast.listener.href}` : 'Output: local mpv',
    `\nLoaded ${tracks.length} tracks and ${bumpers.length} bumpers. ${playing ? 'Resuming playback.' : 'Press Play to start.'}`,
  )
  if (error || bumperWarning) console.warn(error, bumperWarning)
  if (host === '0.0.0.0') {
    for (const nic of Object.values(networkInterfaces()).flat()) {
      if (nic.family === 'IPv4' && !nic.internal) console.log(`LAN: http://${nic.address}:${port}`)
    }
    if (!password) console.warn('No password configured. Use only on trusted networks.')
  }
})
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    checkpoint()
    stop()
    broadcast?.close()
    rmSync(temp, { recursive: true, force: true })
    process.exit()
  })
