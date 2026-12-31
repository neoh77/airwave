import http from 'node:http'
import { spawn } from 'node:child_process'

const pcm = ['-f', 's16le', '-ar', '44100', '-ac', '2']
const bytesPerSecond = 44100 * 4
const silence = Buffer.alloc(bytesPerSecond / 50) // 20 ms

// Interpolate per stereo frame so gain changes don't click at packet boundaries.
export function blend(outgoing, incoming, elapsed, length) {
  const mixed = Buffer.from(incoming)
  for (let i = 0; i < Math.min(outgoing.length, incoming.length); i += 2) {
    const gain = Math.min(1, (elapsed + (i & ~3)) / length)
    mixed.writeInt16LE(
      Math.round(outgoing.readInt16LE(i) * (1 - gain) + incoming.readInt16LE(i) * gain),
      i,
    )
  }
  return mixed
}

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

  play(path, offset = 0, speech = null, gain = this.gain ?? 0) {
    this.stopTrack()
    this.gain = gain
    this.path = path
    this.position = offset
    const mix = speech
      ? [
          '-i',
          speech.path,
          '-filter_complex',
          `[0:a:0]volume=${gain}dB,volume='0.16+0.84*clip((t-${speech.duration})/0.8,0,1)':eval=frame[bed];` +
            `[1:a:0]volume=${speech.gain ?? 0}dB[voice];` +
            '[bed][voice]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.89:level=0:latency=1[mix]',
          '-map',
          '[mix]',
        ]
      : ['-map', '0:a:0', ...(gain ? ['-af', `volume=${gain}dB`] : [])]
    const child = (this.decoder = ffmpeg(['-ss', String(offset), '-i', path, ...mix, ...pcm]))
    const fail = () => {
      if (child !== this.decoder) return
      if (speech) {
        this.onMixEnd?.()
        this.play(path, this.position)
      } else this.onFailure('Cannot decode track. Check FFmpeg and the file.')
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
    this.ahead = []
    this.fade = null
    this.decoder?.kill('SIGKILL')
    this.decoder?.stdout.destroy()
    this.decoder = null
    this.position = 0
    this.paused = false
  }

  // Read ahead to actual decoder EOF. Only commit the next queue entry when
  // the overlap starts; a last-second bumper or voice break can still win.
  frame(child) {
    const seconds = this.fadeSeconds?.() || 0
    const frames = seconds * 50
    while (this.ahead.length <= frames) {
      const data = child.stdout.read(silence.length)
      if (!data) break
      this.ahead.push(data)
    }
    const ended = child.stdout.readableEnded && child.exitCode === 0
    if (ended && !this.ahead.length) {
      this.onEnd()
      return
    }
    if (ended && frames && !this.fade && this.ahead.length <= frames && this.position >= seconds) {
      const tail = this.ahead
      this.onEnd()
      const first = tail.shift()
      this.fade = { tail, length: tail.reduce((n, b) => n + b.length, 0), elapsed: 0 }
      return first
    }
    const chunk = this.ahead.shift()
    if (chunk) this.position += chunk.length / bytesPerSecond
    if (!this.fade) return chunk
    if (!chunk) {
      const part = this.fade.tail.shift()
      if (part) this.fade.length -= part.length
      return part
    }
    const outgoing = this.fade.tail.shift()
    if (!outgoing) {
      this.fade = null
      return chunk
    }
    const result = blend(outgoing, chunk, this.fade.elapsed, this.fade.length)
    this.fade.elapsed += outgoing.length
    return result
  }

  tick() {
    this.due = Math.max(this.due + 20, performance.now())
    this.clock = setTimeout(() => this.tick(), this.due - performance.now())
    const input = this.encoder?.stdin
    if (!input || input.destroyed || input.writableNeedDrain) return
    const child = this.decoder
    let chunk
    if (child && !this.paused) {
      chunk = this.frame(child)
    }
    input.write(chunk || silence)
    this.onFrame?.(child && !this.paused && child === this.decoder, chunk)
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
      if (!this.warning) console.warn(reason, 'Retrying every 3 seconds.')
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
        console.error('Publishing to Icecast.')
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
