import { writeFileSync } from 'node:fs'

export const demos = [
  ['Golden Hour', 'Atlas Park', 'Horizon', 218],
  ['Afterglow', 'Nova Lane', 'Dusk', 244],
  ['Blue Current', 'Elias West', 'Tidal', 192],
  ['City Lights', 'Kairo', 'Neon Nights', 235],
  ['Drift Away', 'Mira Vale', 'Still Water', 262],
  ['Evergreen', 'The North Line', 'Wildwood', 206],
  ['Low Orbit', 'Sora', 'Satellite', 227],
  ['Night Drive', 'Arden Cole', 'Midnight', 253],
  ['Slow Bloom', 'Lyra', 'Petals', 198],
  ['Westward', 'Atlas Park', 'Horizon', 231],
].map(([title, artist, album, duration], id) => ({ title, artist, album, duration, id }))

// Render original ambient loops on demand, keeping the demo independent of network access.
export function render(track, path) {
  const rate = 22050,
    n = rate * track.duration,
    wav = Buffer.alloc(44 + 2 * n)
  wav.write('RIFF')
  wav.write('WAVEfmt ', 8)
  wav.write('data', 36)
  for (const [offset, value] of [
    [4, wav.length - 8],
    [16, 16],
    [24, rate],
    [28, 2 * rate],
    [40, n * 2],
  ])
    wav.writeUInt32LE(value, offset)
  for (const [offset, value] of [
    [20, 1],
    [22, 1],
    [32, 2],
    [34, 16],
  ])
    wav.writeUInt16LE(value, offset)
  const beat = 60 / (72 + track.id * 4),
    loop = new Float32Array(Math.round(rate * beat * 32))
  function note(start, pitch, length, gain) {
    const freq = (110 * 2 ** ((pitch + track.id) / 12) * 2 * Math.PI) / rate
    const offset = Math.floor(rate * start * beat),
      size = length * beat * rate
    for (let i = 0; i < size; i++) {
      const envelope = Math.min(1, i / 600) * (1 - i / size) ** 2
      loop[(offset + i) % loop.length] +=
        gain * envelope * (Math.sin(freq * i) + 0.16 * Math.sin(2.001 * freq * i))
    }
  }
  const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19]
  for (let bar = 0; bar < 8; bar++) {
    const root = scale[(bar * 3 + track.id + Math.floor(bar / 3)) % 5]
    note(bar * 4, root - 12, 6, 4300)
    note(bar * 4, root + 7, 5, 1900)
    for (let j = 0; j < 7; j++)
      note(bar * 4 + j / 2, 12 + scale[(j * j + bar + j * track.id) % 9], 2, 2300)
  }
  for (let i = 0; i < n; i++)
    wav.writeInt16LE(loop[i % loop.length] * Math.min(1, i / rate, (n - i) / rate), 44 + i * 2)
  writeFileSync(path, wav)
}
