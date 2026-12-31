import { writeFile } from 'node:fs/promises'
import { voices } from './voice.mjs'
import { Weather, greeting, showAt, studioDefaults } from './studio.mjs'
import { composeBreak } from './scripts.mjs'

export const defaults = {
  enabled: false,
  name: 'Alex',
  station: 'Airwave',
  personality: 'relaxed',
  humor: 'off',
  voice: 'am_michael',
  every: 3,
  seconds: 15,
  time: true,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
}

const styles = {
  relaxed: [
    ['That was', 'Coming up'],
    ['You just heard', 'Next up'],
  ],
  lively: [
    ['We just played', 'Turn it up for'],
    ['That was', 'Here we go with'],
  ],
  mellow: [
    ['You’ve been listening to', 'Stay with me for'],
    ['That was', 'Let’s ease into'],
  ],
}

export function configuration(value) {
  const { humor = 'off' } = value
  if (!['off', 'playful'].includes(humor)) throw Error('Invalid humor setting.')
  const { enabled, name, station, personality, voice, every, seconds, time, timezone } = value
  if (![name, station].every((s) => typeof s === 'string' && s.trim() && s.length <= 32))
    throw Error('Enter a presenter and station name, up to 32 characters each.')
  if (
    typeof personality !== 'string' ||
    !Object.hasOwn(styles, personality) ||
    typeof voice !== 'string' ||
    !Object.hasOwn(voices, voice)
  )
    throw Error('Invalid presenter or voice.')
  if (
    !Number.isInteger(every) ||
    every < 1 ||
    every > 100 ||
    !Number.isInteger(seconds) ||
    seconds < 5 ||
    seconds > 30
  )
    throw Error('Choose 1–100 songs and a maximum of 5–30 seconds.')
  if (typeof enabled !== 'boolean' || typeof time !== 'boolean' || typeof timezone !== 'string')
    throw Error('Invalid presenter settings.')
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone })
  } catch {
    throw Error('Enter a time zone such as Europe/London or America/New_York.')
  }
  return {
    enabled,
    name: name.trim(),
    station: station.trim(),
    personality,
    humor,
    voice,
    every,
    seconds,
    time,
    timezone,
  }
}

function describe(track) {
  const clean = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '')
  const artist = clean(track.artist)
  const title = clean(track.title)
  const known = artist && !/^unknown artist$/i.test(artist)
  if (!title || /^unknown (title|track)$/i.test(title) || title.length > 55)
    return known && artist.length <= 40 ? artist : ''
  return known && artist.length <= 40 ? `${title} by ${artist}` : title
}

export function announcement(config, previous, next, end, variant, plan = null) {
  const [back, forward] = styles[config.personality][variant % 2]
  const station =
    variant % 2
      ? `This is ${config.station} with your AI host, ${config.name}.`
      : `I'm ${config.name}, your AI host on ${config.station}.`
  const clock =
    config.time &&
    new Intl.DateTimeFormat('en-US', {
      timeZone: config.timezone,
      hour: 'numeric',
      minute: '2-digit',
    })
      .format(end)
      .replace(/\s+/g, ' ')
  const intro = [clock && `It's ${clock}.`, station, config.show && `This is ${config.show}.`]
    .filter(Boolean)
    .join(' ')
  const from = describe(previous)
  const to = describe(next)
  if (plan) {
    if (!from || !to) return ''
    const last = `${plan.back} ${from}.`
    const parts =
      plan.order === 'track first'
        ? [last, intro, plan.bridge]
        : plan.order === 'welcome first'
          ? [plan.bridge, intro, last]
          : [intro, last, plan.bridge]
    return [...parts, `${plan.next} ${to}.`].join(' ')
  }
  // Prefer the next song when there isn't room for both titles.
  const outro = from && `${back} ${from}.`
  const upcoming = to && `${forward} ${to}.`
  const budget = Math.floor(config.seconds * 2.25)
  for (const parts of [
    [intro, outro, upcoming],
    [intro, upcoming],
    [intro, outro],
    [intro],
    [station],
  ]) {
    const text = parts.filter(Boolean).join(' ')
    if (text.length <= 240 && text.split(/\s+/).length <= budget) return text
  }
  return `${config.station} with AI host ${config.name}.`
}

// The player never awaits synthesis. Only a finished clip for this exact
// transition can be claimed at EOF. Each start invalidates the old job.
export class Presenter {
  description = ''

  setDescription(value) {
    if (typeof value !== 'string' || value.length > 400)
      throw Error('Enter an announcer personality of up to 400 characters.')
    const description = value.trim()
    if (description === this.description) return
    this.description = description
    if (this.studio.mode !== 'template') this.job = null
  }

  history = new Map()
  compose = composeBreak
  studio = studioDefaults
  weather = new Weather()
  completed = 0
  variant = 0
  busy = false
  live = null
  #job = null
  get job() {
    return this.#job
  }
  set job(value) {
    this.#job?.controller.abort()
    this.#job = value
  }
  notice = ''

  constructor(config, worker, path) {
    this.config = configuration(config ?? defaults)
    this.worker = worker
    this.path = path
  }

  configure(value) {
    this.config = configuration(value)
    this.reset()
  }

  reset() {
    this.job = null
    this.completed = 0
    this.notice = ''
  }

  eligible(station) {
    return (
      this.config.enabled &&
      !this.live &&
      station.current !== null &&
      station.current < station.size &&
      this.completed + 1 >= this.config.every &&
      station.queue[0]?.id < station.size &&
      !(station.bumperEvery && station.songsSinceBumper + 1 >= station.bumperEvery)
    )
  }

  async draft(config, studio, previous, next, end, remaining, signal, report = () => {}) {
    const start = Date.now()
    const fits = (text) => text.length <= 240 && text.split(/\s+/).length <= config.seconds * 2.25
    const fallback = announcement(config, previous, next, end, this.variant)
    const draft = {
      text: fallback,
      source: studio.mode === 'template' ? 'Template' : 'Template fallback',
    }
    if (!Number.isFinite(remaining) || remaining <= 12000) {
      if (studio.weather || studio.mode !== 'template')
        report('Using a template · limited preparation time')
      return draft
    }
    if (studio.weather) report('Preparing the weather report · Open-Meteo')
    const weather = studio.weather && (await this.weather.report(studio, end).catch(() => null))
    if (
      weather &&
      weather.expires > end + config.seconds * 1000 &&
      fits(`${fallback} ${weather.text}`)
    ) {
      draft.text += ` ${weather.text}`
      draft.expires = weather.expires
    }
    if (studio.weather) {
      if (draft.expires) report('Weather report included')
      else if (!weather || weather.expires <= end + config.seconds * 1000)
        report('Weather omitted · no fresh reading')
      else report('Weather omitted · script too long')
    }
    // Budget for synthesis even on a CPU slower than real time.
    const timeout = Math.floor(
      Math.min(45000, remaining - (Date.now() - start) - Math.max(12000, config.seconds * 1250)),
    )
    if (signal?.aborted) return draft
    if (timeout < 1000) {
      if (studio.mode !== 'template') report('Using a template · reserving time for speech')
      return draft
    }
    const model =
      studio.model ||
      process.env.OLLAMA_MODEL ||
      (studio.mode === 'greeting' ? 'qwen2.5:0.5b' : 'qwen3:1.7b')
    if (studio.mode === 'greeting') {
      report(`Writing the greeting · Ollama / ${model}`)
      const hello = await greeting(
        config.personality,
        { ...process.env, OLLAMA_MODEL: studio.model || process.env.OLLAMA_MODEL },
        Math.min(timeout, 6000),
        this.description,
      ).catch(() => '')
      if (hello && fits(`${hello} ${draft.text}`))
        return { ...draft, text: `${hello} ${draft.text}`, source: 'Ollama greeting' }
      report('Using a template · no usable greeting')
    }
    if (studio.mode !== 'full') return draft
    const host = JSON.stringify([config.name, config.voice])
    const context = {
      host: config.name,
      personality: config.personality,
      description: this.description || undefined,
      humor: config.humor,
      show: config.show,
      previous: describe(previous),
      next: describe(next),
      local: new Intl.DateTimeFormat('en-US', {
        timeZone: config.timezone,
        weekday: 'long',
        hour: 'numeric',
        minute: '2-digit',
      }).format(end),
      weather: draft.expires ? weather.text : undefined,
    }
    report(`Creating the next transition · Ollama / ${model}`)
    const plan = await this.compose(
      context,
      this.history.get(host) || [],
      studio.model,
      timeout,
      process.env,
      signal,
    ).catch(() => null)
    if (!plan) {
      report('Using a template · no valid Ollama response in time')
      return draft
    }
    let text = announcement(config, previous, next, end, this.variant, plan)
    if (!text) {
      report('Using a template · incomplete track details')
      return draft
    }
    if (draft.expires) text += ` ${weather.text}`
    if (!fits(text)) {
      report('Using a template · transition too long')
      return draft
    }
    return { ...draft, text, source: 'Ollama full break', plan, host }
  }

  host(config, show) {
    return show
      ? {
          ...config,
          name: show.name,
          voice: show.voice,
          show: show.title,
          personality: show.personality || config.personality,
          humor: show.humor || config.humor,
        }
      : config
  }

  async preview(studio, previous, next, show) {
    if (this.busy || this.worker.busy)
      throw Error('Presenter busy. Try again after the current announcement is ready.')
    if (!previous || !next) throw Error('Queue two songs for a preview.')
    const config = this.host(this.config, show)
    const draft = await this.draft(config, studio, previous, next, Date.now(), 90000)
    if (this.busy) throw Error('A live break is being prepared. Try again shortly.')
    const { wav, duration } = await this.worker.render({
      text: draft.text,
      voice: config.voice,
      speed: 1,
    })
    if (duration > config.seconds) throw Error('Preview exceeds the presenter duration limit.')
    return { text: draft.text, source: draft.source, audio: wav.toString('base64') }
  }

  activity(station, playing) {
    const idle = (message) => ({ stage: 'idle', message })
    if (this.live)
      return {
        stage: playing ? 'live' : 'idle',
        message: `${this.live.name} ${playing ? 'is on mic' : 'is paused'}`,
        steps: this.live.steps,
      }
    if (this.worker.busy && !this.busy)
      return { stage: 'working', message: 'Generating private audio · Kokoro' }
    if (!this.config.enabled) return idle('Automatic announcements are off')
    const job = this.job
    if (job && job.next === station.queue[0] && this.eligible(station)) {
      const stage = job.clip ? 'ready' : job.status === 'Generating' ? 'working' : 'warning'
      return {
        stage,
        message: job.steps.at(-1),
        steps: job.steps,
        nextId: job.next.id,
        elapsed: Math.floor(((job.finished ?? Date.now()) - job.started) / 1000),
      }
    }
    if (!playing) return idle(station.started ? 'Playback paused' : 'Waiting for playback')
    if (this.eligible(station)) return idle('Waiting for the next announcement slot')
    if (this.notice) return { stage: 'warning', message: this.notice }
    if (!station.queue.length) return idle('Waiting for the next song')
    if (
      station.current >= station.size ||
      station.queue[0].id >= station.size ||
      (station.bumperEvery && station.songsSinceBumper + 1 >= station.bumperEvery)
    )
      return idle('Waiting for the bumper to finish')
    const left = this.config.every - this.completed
    return idle(`Next break in ${left} song${left === 1 ? '' : 's'}`)
  }

  async prepare(station, tracks, position, now = Date.now()) {
    if (!this.eligible(station)) {
      this.job = null
      return
    }
    const previous = tracks[station.current]
    const next = station.queue[0]
    const end = now + 1000 * Math.max(0, previous.duration - position)
    const minute =
      this.config.time && previous.duration > 0 && Number.isFinite(new Date(end).getTime())
        ? Math.floor(end / 60000)
        : null
    const show = showAt(this.studio.shows, this.config.timezone, Number.isFinite(end) ? end : now)
    if (this.job?.next === next && this.job.minute === minute && this.job.show === show) return
    this.job = null
    if (this.busy || this.worker.busy) return
    const config = this.host({ ...this.config, time: minute !== null }, show)
    const job = (this.job = {
      next,
      minute,
      show,
      status: 'Generating',
      started: Date.now(),
      steps: [
        this.studio.mode === 'template'
          ? 'Creating the next transition · Template'
          : 'Preparing the next announcement',
      ],
      controller: new AbortController(),
    })
    // Scope events to this particular transition. A replaced job can finish
    // asynchronously without changing the activity of its replacement.
    const report = (message) => job.steps.push(message)
    this.busy = true
    try {
      Object.assign(
        job,
        await this.draft(
          config,
          this.studio,
          previous,
          tracks[next.id],
          end,
          end - now,
          job.controller.signal,
          report,
        ),
      )
      if (this.job !== job) return
      report(`Generating speech for ${config.name} · Kokoro`)
      const { wav, duration } = await this.worker.render({
        text: job.text,
        voice: config.voice,
        speed: 1,
      })
      if (this.job !== job) return
      if (duration > config.seconds) {
        job.status = 'Too long — skipping'
        report('Skipping break · speech exceeds the time limit')
        return
      }
      await writeFile(this.path, wav, { mode: 0o600 })
      const gain = await this.measureGain?.(this.path)
      if (this.job !== job) return
      job.clip = {
        path: this.path,
        duration,
        text: job.text,
        name: config.name,
        steps: job.steps,
        gain,
      }
      report(`Transition ready · ${job.source} · ${duration.toFixed(1)}s of speech`)
      job.status = job.source === 'Template' ? 'Ready' : `Ready · ${job.source}`
    } catch {
      job.status = 'Speech unavailable — skipping'
      report('Skipping break · speech unavailable')
    } finally {
      job.finished = Date.now()
      this.busy = false
    }
  }

  finish(station, now = Date.now()) {
    const job = this.job
    this.job = null
    if (!this.config.enabled || station.current === null || station.current >= station.size) return
    const due = this.eligible(station)
    this.completed = Math.min(this.config.every, this.completed + 1)
    if (!due) return
    if (
      !job?.clip ||
      (job.expires && now + job.clip.duration * 1000 >= job.expires) ||
      job.show !== showAt(this.studio.shows, this.config.timezone, now) ||
      job.next !== station.queue[0] ||
      (job.minute !== null && job.minute !== Math.floor(now / 60000))
    ) {
      this.notice =
        job && !job.clip && job.status !== 'Generating'
          ? job.status
          : 'Last break skipped — late or changed'
      return
    }
    this.reset()
    if (job.plan) {
      const recent = this.history.get(job.host) || []
      this.history.delete(job.host)
      this.history.set(job.host, [job.plan, ...recent.slice(0, 2)])
      if (this.history.size > 32) this.history.delete(this.history.keys().next().value)
    }
    this.variant++
    return job.clip
  }
}
