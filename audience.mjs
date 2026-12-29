import http from 'node:http'
import { randomUUID } from 'node:crypto'

const escape = (text) =>
  String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

export class Audience {
  pending = []
  recent = new Map()
  stats = null
  peak = 0

  async measure(target, enabled) {
    if (!enabled) {
      this.peak = 0
      this.stats = null
      return
    }
    try {
      const res = await fetch(new URL('/status-json.xsl', target), {
        signal: AbortSignal.timeout(3000),
      })
      if (!res.ok) throw Error()
      const sources = (await res.json()).icestats.source || []
      const source = []
        .concat(sources)
        .find((s) => s.listenurl && new URL(s.listenurl).pathname === target.pathname)
      const count = Number(source?.listeners ?? 0)
      if (!Number.isSafeInteger(count) || count < 0) throw Error()
      this.peak = Math.max(this.peak, count)
      this.stats = { count, peak: this.peak }
    } catch {
      this.stats = null
    }
  }

  moderate(key, accept, station) {
    const index = this.pending.findIndex((item) => item.key === key)
    if (index < 0) throw Error('That request is no longer pending.')
    const [item] = this.pending.splice(index, 1)
    if (accept) station.add(item.id)
  }

  // A separate listener socket never serves the operator API, artwork or paths.
  server(snapshot) {
    return http.createServer(async (req, res) => {
      const reply = (status, message) => {
        res.writeHead(status, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        })
        res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Request a song</title>
          <style>body{max-width:38rem;margin:3rem auto;padding:1rem;background:#101318;color:white;font:16px system-ui}a{color:#62edbc}button,input{font:inherit;padding:8px;margin:6px}button{cursor:pointer}</style>
          <h1>Request a song</h1>${message}`)
      }
      try {
        const { enabled, tracks, revision } = snapshot()
        if (!enabled) return reply(404, 'Requests are closed.')
        const url = new URL(req.url, 'http://localhost')
        if (req.method === 'GET' && url.pathname === '/') {
          const query = (url.searchParams.get('q') || '').trim().slice(0, 80)
          const matches = []
          if (query)
            for (const track of tracks) {
              if (`${track.title} ${track.artist}`.toLowerCase().includes(query.toLowerCase()))
                matches.push(
                  `<div><button name="id" value="${track.id}">Request</button>${escape(track.title)} · ${escape(track.artist)}</div>`,
                )
              if (matches.length === 20) break
            }
          return reply(
            200,
            `<p>Requests go to the station for approval.</p><form><input aria-label="Artist or title" name="q" required placeholder="Artist or title" value="${escape(query)}"><button>Search</button></form>
          <form method="post" action="/request"><input type="hidden" name="revision" value="${revision}">${matches.join('') || (query ? 'No matches.' : '')}</form>`,
          )
        }
        if (req.method !== 'POST' || url.pathname !== '/request') return reply(404, 'Not found.')
        if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)
          return reply(403, 'Invalid origin.')
        let body = ''
        for await (const chunk of req) {
          body += chunk
          if (body.length > 512) return reply(413, 'Request too large.')
        }
        const params = new URLSearchParams(body)
        const id = Number(params.get('id'))
        const current = snapshot()
        if (
          !current.enabled ||
          current.revision !== Number(params.get('revision')) ||
          !params.has('id') ||
          !Number.isInteger(id) ||
          !current.tracks[id]
        )
          return reply(400, 'Search again before requesting.')
        const now = Date.now()
        for (const [addr, until] of this.recent) if (until <= now) this.recent.delete(addr)
        const addr = req.socket.remoteAddress
        if (
          this.recent.has(addr) ||
          this.pending.length >= 50 ||
          this.pending.some((item) => item.id === id)
        )
          return reply(429, 'Already pending or busy. Try again later.')
        this.recent.set(addr, now + 30000)
        this.pending.push({ id, key: randomUUID() })
        reply(202, 'Sent for approval. <a href="/">Back to search</a>')
      } catch {
        reply(400, 'Invalid request.')
      }
    })
  }
}
