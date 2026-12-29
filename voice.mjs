import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const voices = {
  am_michael: 'Michael · American',
  af_heart: 'Heart · American',
  af_bella: 'Bella · American',
}

// Migrate saved host settings only. New requests must use an available voice.
export function migrateHosts(settings) {
  for (const host of [settings.presenter, ...(settings.studio?.shows ?? [])]) {
    if (!host) continue
    if (host.voice === 'bm_george' || host.voice === 'bm_lewis') host.voice = 'am_michael'
    if (host.voice === 'bf_emma') host.voice = 'af_heart'
  }
}

function script({ text, voice, speed }) {
  if (typeof text !== 'string' || !text.trim() || text.length > 240)
    throw Error('Enter a station ID of 1–240 characters.')
  if (typeof voice !== 'string' || !Object.hasOwn(voices, voice)) throw Error('Unknown voice.')
  if (!Number.isFinite(speed) || speed < 0.75 || speed > 1.25) throw Error('Invalid voice speed.')
  return { text: text.trim(), voice, speed }
}

// The worker emits canonical 24 kHz mono PCM WAVs, at most 30 seconds.
function validate(wav) {
  if (
    wav.length <= 44 ||
    wav.length > 1440044 ||
    wav.length % 2 ||
    wav.toString('ascii', 0, 4) !== 'RIFF' ||
    wav.readUInt32LE(4) !== wav.length - 8 ||
    wav.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
    wav.readUInt32LE(16) !== 16 ||
    wav.readUInt16LE(20) !== 1 ||
    wav.readUInt16LE(22) !== 1 ||
    wav.readUInt32LE(24) !== 24000 ||
    wav.readUInt16LE(34) !== 16 ||
    wav.toString('ascii', 36, 40) !== 'data' ||
    wav.readUInt32LE(40) !== wav.length - 44
  )
    throw Error('Invalid speech audio. Try a shorter station ID.')
  return wav
}

export class VoiceCache {
  busy = false
  constructor(dir, url) {
    this.dir = dir
    this.url = url
  }

  async prune(approved) {
    const files = (await readdir(this.dir)).filter(
      (name) => /^[0-9a-f]{64}\.wav$/.test(name) && !approved.has(name.slice(0, -4)),
    )
    if (files.length < 32) return
    const drafts = await Promise.all(
      files.map(async (name) => {
        const path = join(this.dir, name)
        return { path, key: name.slice(0, -4), time: (await stat(path)).mtimeMs }
      }),
    )
    drafts.sort((a, b) => b.time - a.time)
    for (const draft of drafts.slice(31)) if (!approved.has(draft.key)) await unlink(draft.path)
  }

  // Live presenter breaks and operator previews share one inference slot.
  async render(input) {
    if (!this.url) throw Error('Voice generation is disabled.')
    if (this.busy) throw Error('Another announcement is being generated. Try again shortly.')
    this.busy = true
    try {
      const res = await fetch(new URL('/speech', this.url), {
        method: 'POST',
        body: JSON.stringify(script(input)),
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(90000),
      }).catch(() => {
        throw Error('Cannot reach Kokoro. Check the voice service and retry.')
      })
      if (res.status === 422) throw Error('Try a shorter announcement (maximum 30 seconds).')
      const length = Number(res.headers.get('content-length'))
      if (!res.ok || !(length > 44 && length <= 1440044))
        throw Error('Kokoro could not generate this announcement.')
      const wav = validate(Buffer.from(await res.arrayBuffer()))
      return { wav, duration: (wav.length - 44) / 48000 }
    } finally {
      this.busy = false
    }
  }

  async clip(input, approved = null) {
    const data = script(input)
    const body = JSON.stringify(data)
    const key = createHash('sha256')
      .update('kokoro-int8-v1:' + body)
      .digest('hex')
    const path = join(this.dir, `${key}.wav`)
    let wav
    try {
      wav = validate(await readFile(path))
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
      if (!approved) throw Error('Preview this station ID before adding it.')
    }
    const cached = !!wav
    if (!cached) {
      wav = (await this.render(data)).wav
      this.busy = true
      try {
        await mkdir(this.dir, { recursive: true, mode: 0o700 })
        await this.prune(approved)
        await writeFile(path + '.tmp', wav, { mode: 0o600 })
        await rename(path + '.tmp', path)
      } finally {
        this.busy = false
      }
    }
    return {
      wav,
      cached,
      track: {
        path,
        bumper: true,
        voiceKey: key,
        title: data.text,
        artist: voices[data.voice],
        album: 'AI station ID',
        duration: (wav.length - 44) / 48000,
      },
    }
  }
}
