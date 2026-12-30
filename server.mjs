import http from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { opendir, realpath } from 'node:fs/promises'
import { tmpdir, homedir, networkInterfaces } from 'node:os'
import { join, resolve, basename, extname, dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { parseFile, selectCover } from 'music-metadata'
import { demos, render } from './demo.mjs'
import { Station } from './station.mjs'
import { Broadcast } from './stream.mjs'
import { VoiceCache, voices, migrateHosts } from './voice.mjs'
import { Presenter } from './presenter.mjs'
import { showAt, studioSettings, studioDefaults } from './studio.mjs'
import { Audience } from './audience.mjs'
import { installed } from './scripts.mjs'

const broadcast = process.env.ICECAST_URL ? new Broadcast(process.env, finish, failed) : null

const temp = mkdtempSync(join(tmpdir(), 'airwave-'))
const config = process.env.AIRWAVE_CONFIG || '.airwave.json'
const password = process.env.AIRWAVE_PASSWORD
const settings = existsSync(config) ? JSON.parse(readFileSync(config)) : {}
migrateHosts(settings)
const voiceCache = new VoiceCache(
  resolve(dirname(config), '.airwave-voice'),
  process.env.KOKORO_URL,
)
const presenter = new Presenter(settings.presenter, voiceCache, join(temp, 'presenter.wav'))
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
function save() {
  writeFileSync(
    config,
    JSON.stringify({
      folder,
      bumperFolder,
      presenter: presenter.config,
      announcerDescription: presenter.description,
      studio: presenter.studio,
      stationIds: [...approved.values()].map(({ input }) => input),
      bumperEvery: settings.bumperEvery ?? 0,
      volume,
      auto: station.auto,
    }),
    { mode: 0o600 },
  )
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
          duration: format.duration || 0,
        })
      } catch (e) {
        console.warn('Skipping', path, e.message)
      }
    }
  }
}
async function load(input, isBumper = false) {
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
      if (join(dir, '/').startsWith(join(voiceCache.dir, '/')))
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
      revision++
      return
    }
    stop()
    presenter.reset()
    tracks = list
    audience.pending = []
    folder = dir
    revision++
    station = new Station(tracks.length)
    station.setAuto(settings.auto ?? true)
    bumpers.forEach((track, index) => (track.id = tracks.length + index))
    if (bumpers.length) station.setBumpers(bumpers.length, settings.bumperEvery ?? 0)
    error = ''
  } finally {
    scanning = false
  }
}
function send(...command) {
  player?.stdio[3].write(JSON.stringify({ command }) + '\n')
}
function stop() {
  presenter.job = null
  presenter.live = null
  broadcast?.stopTrack()
  player?.kill()
  player = null
  playing = false
  position = 0
}
function prepare() {
  if (presenter.live?.mixed && broadcast.position >= presenter.live.duration) presenter.live = null
  if (playing && !presenter.live && presenter.config.enabled)
    void presenter.prepare(station, tracks, broadcast?.position ?? position)
}
setInterval(prepare, 500).unref()

if (broadcast) {
  broadcast.onMixEnd = () => {
    presenter.live = null
  }
  broadcast.fadeSeconds = () => {
    const seconds = presenter.studio.crossfade
    const current = tracks[station.current]
    const next = tracks[station.queue[0]?.id]
    if (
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

function failed(message) {
  if (presenter.live) return start()
  stop()
  error = message
}
function finish() {
  // Reserve the actual next song before going on mic. Queue edits during
  // the break apply after that song, and speech never counts as a song.
  if (presenter.live?.mixed) presenter.live = null
  if (presenter.live) return start()
  const clip = presenter.finish(station)
  station.finish()
  start(clip)
}
function start(clip = null) {
  stop()
  error = ''
  presenter.live = clip
  const song = getTrack(station.current)
  if (clip && broadcast && presenter.studio.duck && song.duration > clip.duration + 1)
    clip.mixed = true
  const track = clip && !clip.mixed ? clip : song
  if (!track) return
  station.started = true
  const path = track.path || join(temp, `${track.id}.wav`)
  if (!track.path && !existsSync(path)) render(track, path)
  if (broadcast) {
    broadcast.play(path, 0, clip?.mixed ? clip : null)
    playing = true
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
      ...(process.env.AIRWAVE_TEST_AUDIO === 'null' ? ['--ao=null'] : []),
      '--',
      path,
    ],
    { stdio: ['ignore', 'ignore', 'inherit', 'pipe'] },
  ))
  playing = true
  prepare()
  child.stdio[3].on('error', () => {})
  const lines = createInterface({ input: child.stdio[3] })
  lines.on('error', () => {})
  lines.on('line', (line) => {
    if (child !== player) return
    const msg = JSON.parse(line)
    if (msg.name === 'time-pos' && typeof msg.data === 'number') position = msg.data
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
function action({ action, id, value, key, version }) {
  if (version !== revision) throw Error('Library changed. Please try again.')
  if (['add', 'select'].includes(action) && (!Number.isInteger(id) || !getTrack(id)))
    throw Error('Unknown track')
  switch (action) {
    case 'play':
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
        start()
      }
      break
    case 'pause':
      if (broadcast) broadcast.paused = true
      send('set_property', 'pause', true)
      playing = false
      break
    case 'select':
      station.select(id)
      start()
      break
    case 'next':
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
      measure()
      save()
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
      if (broadcast?.decoder) {
        if (presenter.live?.mixed) presenter.live = null
        broadcast.play(
          broadcast.path,
          Math.min(value, (presenter.live || getTrack(station.current)).duration || value),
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
        bumpers.forEach((track, i) => (track.id = tracks.length + i))
        revision++
        save()
      } else if (body.action === 'load' || body.action === 'loadBumpers') {
        await load(body.value.trim(), body.action === 'loadBumpers')
        save()
      } else action(body)
      return reply({})
    }
    if (route === '/models') return reply(await installed())
    if (route === '/state')
      return reply({
        revision,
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
          activity: presenter.activity(station, playing),
          live: presenter.live && {
            name: presenter.live.name,
            text: presenter.live.text,
            mixed: !!presenter.live.mixed,
            duration: presenter.live.duration,
          },
        },
        scanning,
        playing,
        position: broadcast?.position ?? position,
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
    `\nLoaded ${tracks.length} tracks and ${bumpers.length} bumpers. Press Play to start.`,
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
    stop()
    broadcast?.close()
    rmSync(temp, { recursive: true, force: true })
    process.exit()
  })
