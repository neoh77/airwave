export const defaults = {
  intelligent: false,
  normalize: false,
  intros: false,
  song: 0,
  artist: 0,
  album: 0,
}

function integer(n, max) {
  if (!Number.isInteger(n) || n < 0 || n > max)
    throw Error(`Enter a whole number from 0 to ${max}.`)
  return n
}

export function options(input) {
  const result = {}
  for (const [name, value] of Object.entries(defaults)) {
    if (typeof input[name] !== typeof value) throw Error('Invalid programming settings.')
    result[name] = typeof value === 'boolean' ? input[name] : integer(input[name], 100)
  }
  return result
}

export function annotation({ rating, cue }, duration) {
  if (cue !== null && (!Number.isFinite(cue) || cue < 0 || cue > duration))
    throw Error('Enter a vocal cue within the song.')
  return { rating: integer(rating, 5), cue }
}

export function playlist({ name, genre, decade, rating, before }) {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 60 ||
    typeof genre !== 'string' ||
    genre.length > 60 ||
    typeof before !== 'string' ||
    (before && !/^\d{4}-\d\d-\d\d$/.test(before)) ||
    (before && !Number.isFinite(Date.parse(before))) ||
    decade % 10
  )
    throw Error('Check the playlist name, genre, decade and date.')
  return {
    name: name.trim(),
    genre: genre.trim(),
    decade: integer(decade, 9990),
    rating: integer(rating, 5),
    before,
  }
}

export function matches(track, info, rule) {
  return (
    (!rule.genre || track.genre?.toLowerCase() === rule.genre.toLowerCase()) &&
    (!rule.decade || Math.floor(track.year / 10) * 10 === rule.decade) &&
    (info.rating || 0) >= rule.rating &&
    (!rule.before || !info.played || info.played < Date.parse(rule.before))
  )
}

export function gain(data) {
  if (!Number.isFinite(data?.lufs) || !Number.isFinite(data?.peak)) return 0
  return Math.min(12, -16 - data.lufs, -2 - data.peak)
}

export function fits(duration, info, analysis) {
  const cue = info.cue ?? (analysis?.confident ? analysis.intro : 0)
  return duration + 1 <= cue
}

function compatibility(a, b) {
  if (!a || !b) return 0
  let score = 0
  if (a.genre && a.genre.toLowerCase() === b.genre?.toLowerCase()) score++
  if (a.key && a.key === b.key) score++
  if (a.bpm && b.bpm) score += Math.max(0, 1 - Math.abs(a.bpm - b.bpm) / 25)
  if (a.energy != null && b.energy != null) score += 1 - Math.abs(a.energy - b.energy) / 100
  return score
}

// Prefer preserving song separation, then artist, then album. Score only
// within the best available tier and randomize close transitions.
export function choose(station, tracks, results, rules) {
  const recent = [...station.history, station.current, ...station.queue.map((x) => x.id)]
    .filter((id) => id != null && id < tracks.length)
    .slice(-100)
    .reverse()
    .map((id) => tracks[id])
  const previous = results.get(recent[0]?.path)
  const tags = (field) =>
    new Set(
      recent
        .slice(0, rules[field])
        .map((t) => t[field].trim().toLowerCase())
        .filter((v) => v !== `unknown ${field}`),
    )
  const artists = tags('artist'),
    albums = tags('album')
  const songs = new Set(recent.slice(0, rules.song))
  const avoid = new Set(recent.slice(0, Math.min(4, tracks.length - 1)))
  let best = -Infinity,
    pick
  for (const track of tracks) {
    const song = songs.has(track),
      artist = artists.has(track.artist.trim().toLowerCase())
    const album = albums.has(track.album.trim().toLowerCase())
    const rank = (song ? 4 : 0) + (artist ? 2 : 0) + (album ? 1 : 0)
    const score =
      -rank * 20 -
      (avoid.has(track) ? 6 : 0) +
      Math.random() +
      (rules.intelligent ? compatibility(previous, results.get(track.path)) : 0)
    if (score > best) {
      best = score
      const relaxed = [song && 'song', artist && 'artist', album && 'album'].filter(Boolean)
      pick = { id: track.id, relaxed: relaxed.join(', ') }
    }
  }
  return pick
}
