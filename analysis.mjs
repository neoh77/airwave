import FFT from 'fft.js'
import { spawn } from 'node:child_process'
import { Worker, workerData, parentPort, isMainThread, threadId } from 'node:worker_threads'
import { readFile, stat, writeFile, rename } from 'node:fs/promises'

// One bounded mono excerpt for musical features; EBU R128 measures the entire stereo file.
export function measureAudio(path, music = false, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-nostats',
        '-threads',
        '1',
        '-filter_threads',
        '1',
        '-i',
        path,
        '-map',
        '0:a:0',
        '-af',
        'aformat=channel_layouts=stereo,ebur128=peak=true:framelog=verbose',
        '-ar',
        '8000',
        '-ac',
        '1',
        '-f',
        's16le',
        'pipe:1',
      ],
      { signal, timeout: music ? 180000 : 15000, killSignal: 'SIGKILL' },
    )
    let log = '',
      length = 0
    const pcm = Buffer.alloc(music ? 60 * 16000 : 0)
    child.stdout.on('data', (chunk) => {
      if (length < pcm.length) length += chunk.copy(pcm, length)
    })
    child.stderr.on('data', (chunk) => {
      log = (log + chunk).slice(-4096)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      const summary = log.slice(log.lastIndexOf('Summary:'))
      const lufs = Number(summary.match(/I:\s+(-?[\d.]+) LUFS/)?.[1])
      const peak = Number(summary.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1])
      if (code || !Number.isFinite(lufs + peak) || lufs <= -70)
        return reject(Error('No usable loudness measurement'))
      const features = music
        ? describe(new Int16Array(pcm.buffer, pcm.byteOffset, length >> 1))
        : {}
      resolve({ lufs, peak, ...features })
    })
  })
}

// 20 ms onset envelope, pitch-class histogram and sustained vocal-band changes.
export function describe(samples) {
  const fft = new FFT(1024),
    spectrum = fft.createComplexArray()
  const frame = new Float64Array(1024),
    previous = new Float64Array(512)
  const chroma = Array(12).fill(0),
    flux = [],
    bands = []
  const window = frame.map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 1024))
  let energy = 0
  for (let start = 0; start + 1024 <= samples.length; start += 160) {
    for (let i = 0; i < 1024; i++) frame[i] = samples[start + i] * window[i]
    fft.realTransform(spectrum, frame)
    let onset = 0,
      total = 0,
      voice = 0,
      fundamental = 0,
      strongest = 0
    for (let k = 6; k < 512; k++) {
      const power = spectrum[k * 2] ** 2 + spectrum[k * 2 + 1] ** 2
      const hz = (k * 8000) / 1024
      const magnitude = Math.sqrt(power)
      onset += Math.max(0, magnitude - previous[k])
      previous[k] = magnitude
      total += power
      if (hz >= 350 && hz < 3300) voice += power
      if (hz >= 95 && hz < 400 && power > strongest) {
        strongest = power
        fundamental = k
      }
      if (hz >= 90 && hz < 1500) chroma[Math.round(69 + 12 * Math.log2(hz / 440)) % 12] += power
    }
    flux.push(onset)
    energy += total
    bands.push({ voice, total, fundamental, strongest })
  }
  const mean = flux.reduce((a, b) => a + b, 0) / flux.length
  // Smooth small onset jitter and favor the faster pulse over half-time
  // when the two peaks are comparable.
  const envelope = flux.map(
    (v, i) => (2 * v + (flux[i - 1] ?? mean) + (flux[i + 1] ?? mean)) / 4 - mean,
  )
  let best = envelope.reduce((sum, x) => sum + x * x, 0) * 0.12,
    bpm = null
  for (let lag = 17; lag <= 50 && flux.length >= 300; lag++) {
    let score = 0
    for (let i = lag; i < flux.length; i++) score += envelope[i] * envelope[i - lag]
    if (lag > 40) score *= 0.75
    if (score > best) {
      best = score
      bpm = Math.round(3000 / lag)
    }
  }
  let key = null
  best = 0
  for (let i = 0; i < 12; i++) {
    for (const third of [3, 4]) {
      const score = chroma[i] + 0.7 * chroma[(i + third) % 12] + 0.8 * chroma[(i + 7) % 12]
      if (score > best) {
        best = score
        key = 'C C# D D# E F F# G G# A A# B'.split(' ')[i] + (third === 3 ? 'm' : '')
      }
    }
  }
  // Require a clear change from an instrumental bed to pitched, varying speech-like
  // frames. Ambiguous earlier passages invalidate the estimate for talk-over.
  let intro = null,
    confident = false,
    ambiguous = false
  for (let i = 0; i + 50 <= bands.length; i += 25) {
    const voiced = bands
      .slice(i, i + 50)
      .filter(
        (b) =>
          b.total > (energy / bands.length) * 0.02 &&
          b.voice > b.total * 0.12 &&
          b.strongest > b.total * 0.04,
      )
    if (voiced.length >= 27 && new Set(voiced.map((b) => b.fundamental)).size >= 4) {
      intro = i / 50
      confident = !ambiguous && intro >= 2
      break
    }
    if (voiced.length > 16) ambiguous = true
  }
  // Relative transient activity, independent of mastering volume.
  const activity = mean / Math.sqrt(energy / bands.length)
  return {
    bpm,
    key,
    intro,
    confident,
    energy: Number.isFinite(activity) ? Math.min(100, Math.round(activity * 25)) : null,
  }
}

async function scan({ file, paths }, signal) {
  let cache = {}
  try {
    cache = JSON.parse(await readFile(file, 'utf8'))
  } catch {}
  let dirty = 0
  async function flush() {
    if (!dirty) return
    const temp = `${file}.${threadId}.tmp`
    await writeFile(temp, JSON.stringify(cache), { mode: 0o600 })
    await rename(temp, file)
    dirty = 0
  }
  for (const [path, genre] of paths) {
    if (signal.aborted) return
    try {
      const { size, mtimeMs } = await stat(path)
      const stamp = `${size}:${mtimeMs}`
      if (cache[path]?.stamp !== stamp) {
        cache[path] = { stamp, data: { ...(await measureAudio(path, true, signal)), genre } }
        dirty++
      }
      parentPort.postMessage({ path, data: { ...cache[path].data, genre } })
    } catch {
      parentPort.postMessage({ path })
    }
    if (dirty >= 20) await flush()
  }
  await flush()
}
if (!isMainThread && workerData?.paths) {
  const controller = new AbortController()
  parentPort.once('message', () => controller.abort())
  try {
    await scan(workerData, controller.signal)
  } finally {
    parentPort.close()
  }
}

export class Analyzer {
  results = new Map()
  status = ''
  start(file, tracks, enabled, onDone) {
    this.worker?.postMessage('stop')
    this.worker = null
    this.results.clear()
    this.status = ''
    const paths = tracks.filter((t) => t.path).map((t) => [t.path, t.genre])
    if (!enabled || !paths.length) return
    let done = 0,
      failed = 0
    this.status = `Analyzing 0/${paths.length}`
    const worker = (this.worker = new Worker(new URL(import.meta.url), {
      workerData: { file, paths },
    }))
    worker.on('message', ({ path, data }) => {
      if (worker !== this.worker) return
      if (data) this.results.set(path, data)
      else failed++
      this.status = `Analyzed ${++done}/${paths.length} · ${failed} unavailable`
    })
    worker.on('error', () => {
      if (worker === this.worker) this.status = 'Analysis interrupted. Check FFmpeg and storage.'
    })
    worker.on('exit', (code) => {
      if (worker === this.worker && code === 0) onDone?.()
    })
  }
}
