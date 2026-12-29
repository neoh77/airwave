import http from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { opendir, realpath } from 'node:fs/promises'
import { tmpdir, homedir, networkInterfaces } from 'node:os'
import { join, resolve, basename, extname } from 'node:path'
import { createInterface } from 'node:readline'
import { parseFile, selectCover } from 'music-metadata'
import { demos, render } from './demo.mjs'
import { Station } from './station.mjs'
import { Broadcast } from './stream.mjs'

const broadcast = process.env.ICECAST_URL
  ? new Broadcast(
      process.env,
      () => {
        station.finish()
        start()
      },
      (message) => {
        stop()
        error = message
      },
    )
  : null

const temp = mkdtempSync(join(tmpdir(), 'airwave-'))
const config = process.env.AIRWAVE_CONFIG || '.airwave.json'
const password = process.env.AIRWAVE_PASSWORD
const settings = existsSync(config) ? JSON.parse(readFileSync(config)) : {}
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
      station.setBumpers(list.length, dir ? (settings.bumperEvery ?? 0) : 0)
      bumperFolder = dir
      bumpers = list
      bumperWarning = ''
      settings.bumperEvery = station.bumperEvery
      revision++
      return
    }
    stop()
    tracks = list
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
  broadcast?.stopTrack()
  player?.kill()
  player = null
  playing = false
  position = 0
}
function start() {
  stop()
  error = ''
  const track = getTrack(station.current)
  if (!track) return
  station.started = true
  const path = track.path || join(temp, `${track.id}.wav`)
  if (!track.path && !existsSync(path)) render(track, path)
  if (broadcast) {
    broadcast.play(path)
    playing = true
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
    stop()
    if (code !== 0) {
      error = 'Playback failed. Check the file and the station’s audio output.'
      return
    }
    station.finish()
    start()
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
      station.next()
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
        broadcast.play(broadcast.path, Math.min(value, getTrack(station.current).duration || value))
        broadcast.paused = !playing
      } else send('seek', value, 'absolute+exact')
      break
    default:
      throw Error('Unknown command')
  }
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
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" +
      (broadcast ? `; media-src ${broadcast.listener.origin}` : ''),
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
      if (body.action === 'load' || body.action === 'loadBumpers') {
        await load(body.value.trim(), body.action === 'loadBumpers')
        save()
      } else action(body)
      return reply({})
    }
    if (route === '/state')
      return reply({
        revision,
        folder,
        bumperFolder,
        bumperWarning,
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
    if (route === '/bumpers') return reply(bumpers.map(({ path, ...info }) => info))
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
if (bumperFolder) {
  try {
    await load(bumperFolder, true)
  } catch (e) {
    bumperWarning = `Bumpers disabled: ${e.message}`
  }
}
const host = process.env.HOST || '0.0.0.0'
server.listen(Number(process.env.PORT || 3000), host, () => {
  const port = server.address().port
  console.log(`Airwave: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`)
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
