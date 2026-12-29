import http from 'node:http'
import { spawn } from 'node:child_process'

const pcm = ['-f', 's16le', '-ar', '44100', '-ac', '2']
const bytesPerSecond = 44100 * 4
const silence = Buffer.alloc(bytesPerSecond / 50) // 20 ms

function ffmpeg(args, input = 'ignore') {
  return spawn('ffmpeg', ['-nostdin', '-loglevel', 'error', ...args, 'pipe:1'], {
    stdio: [input, 'pipe', 'inherit'],
  })
}

function endpoint(value) {
  const url = URL.parse(value)
  if (
    !url ||
    url.protocol !== 'http:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname === '/'
  )
    throw Error('Use an HTTP Icecast URL with a mount path and no credentials or query.')
  return url
}

// The broadcast clock and encoder outlive individual decoders. A pause,
// empty queue or slow file open produces silence on the same connection.
export class Broadcast {
  status = 'Idle'
  warning = ''
  position = 0
  paused = false

  constructor(env, onEnd, onFailure) {
    this.target = endpoint(env.ICECAST_URL)
    this.listener = endpoint(env.ICECAST_LISTEN_URL || env.ICECAST_URL)
    if (!env.ICECAST_PASSWORD) throw Error('Set ICECAST_PASSWORD for streaming.')
    this.auth = `${env.ICECAST_USER || 'source'}:${env.ICECAST_PASSWORD}`
    this.onEnd = onEnd
    this.onFailure = onFailure
  }

  play(path, offset = 0) {
    this.stopTrack()
    this.path = path
    this.position = offset
    const child = (this.decoder = ffmpeg([
      '-ss',
      String(offset),
      '-i',
      path,
      '-map',
      '0:a:0',
      ...pcm,
    ]))
    const fail = () => {
      if (child === this.decoder) this.onFailure('Cannot decode track. Check FFmpeg and the file.')
    }
    child.on('error', fail)
    child.stdout.on('error', fail)
    // Consume only on clock ticks; the pipe limits how far decoding runs ahead.
    child.stdout.on('readable', () => {})
    child.on('exit', (code) => {
      if (code !== 0) fail()
    })
    if (!this.clock) {
      this.connect()
      this.due = performance.now()
      this.tick()
    }
  }

  stopTrack() {
    this.decoder?.kill('SIGKILL')
    this.decoder?.stdout.destroy()
    this.decoder = null
    this.position = 0
    this.paused = false
  }

  tick() {
    this.due = Math.max(this.due + 20, performance.now())
    this.clock = setTimeout(() => this.tick(), this.due - performance.now())
    const input = this.encoder?.stdin
    if (!input || input.destroyed || input.writableNeedDrain) return
    const child = this.decoder
    let chunk
    if (child && !this.paused) {
      chunk = child.stdout.read(silence.length)
      if (chunk) this.position += chunk.length / bytesPerSecond
      else if (child.stdout.readableEnded && child.exitCode === 0) this.onEnd()
    }
    input.write(chunk || silence)
  }

  connect() {
    this.status = 'Connecting'
    const req = (this.request = http.request(this.target, {
      method: 'PUT',
      auth: this.auth,
      agent: false,
      headers: { 'Content-Type': 'audio/mpeg', 'Ice-Name': 'Airwave', 'Ice-Public': '0' },
    }))
    const retry = (reason) => {
      if (this.request !== req) return
      this.disconnect()
      this.status = 'Retrying'
      this.warning = `${reason} Retrying in 3 seconds.`
      this.retry = setTimeout(() => this.connect(), 3000)
    }
    const start = () => {
      if (this.request !== req || this.encoder) return
      clearTimeout(this.timeout)
      const encoder = (this.encoder = ffmpeg(
        [
          ...pcm,
          '-probesize',
          '32',
          '-analyzeduration',
          '0',
          '-i',
          'pipe:0',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '128k',
          '-f',
          'mp3',
          '-flush_packets',
          '1',
        ],
        'pipe',
      ))
      const failed = () => retry('Encoder failed. Check FFmpeg and libmp3lame.')
      encoder.on('error', failed)
      encoder.on('close', failed)
      encoder.stdin.on('error', failed)
      encoder.stdout.on('error', failed)
      encoder.stdout.once('data', () => {
        if (this.request !== req) return
        this.warning = ''
        this.status = 'Connected'
      })
      encoder.stdout.pipe(req, { end: false })
    }
    req.on('continue', start)
    req.on('response', (res) => {
      res.on('error', () => retry('Icecast disconnected.'))
      res.resume()
      if (res.statusCode === 200) start()
      else retry(`Icecast rejected the source (HTTP ${res.statusCode}).`)
    })
    req.on('error', () => retry('Cannot reach Icecast.'))
    req.on('close', () => retry('Icecast disconnected.'))
    req.setTimeout(15000, () => retry('Icecast stopped accepting audio.'))
    this.timeout = setTimeout(() => retry('Icecast handshake timed out.'), 8000)
    // Icecast 2.4 expects an unframed continuous body, without HTTP chunks.
    req.useChunkedEncodingByDefault = false
    req.setHeader('Expect', '100-continue')
    req.flushHeaders()
  }

  disconnect() {
    clearTimeout(this.timeout)
    clearTimeout(this.retry)
    this.request?.destroy()
    this.request = null
    this.encoder?.kill('SIGKILL')
    this.encoder = null
  }

  close() {
    clearTimeout(this.clock)
    this.clock = null
    this.stopTrack()
    this.disconnect()
  }
}
