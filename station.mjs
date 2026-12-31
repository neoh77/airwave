export class Station {
  auto = true
  queue = []
  history = []
  current = null
  sequence = 0
  started = false
  bumperCount = 0
  bumperEvery = 0
  songsSinceBumper = 0
  lastBumper = null
  constructor(size) {
    this.size = size
    if (size) this.current = 0
    this.fill()
  }
  fill() {
    if (!this.auto || !this.size) return
    while (this.queue.length < 4) {
      if (this.choose) {
        this.queue.push({ ...this.choose(this), key: ++this.sequence, random: true })
        continue
      }
      const recent = [this.current, ...this.queue.map((x) => x.id)]
        .filter((id) => id !== null && id < this.size)
        .slice(1 - this.size)
      let id = Math.floor(Math.random() * this.size)
      while (this.size > 1 && recent.includes(id)) id = (id + 1) % this.size
      this.queue.push({ id, key: ++this.sequence, random: true })
    }
  }
  replan() {
    this.queue = this.queue.filter((x) => !x.random)
    this.fill()
  }
  setBumpers(count, every) {
    if (this.current !== null && this.current >= this.size)
      throw Error('Wait for the current bumper to finish before changing its folder.')
    // A rescan can reassign bumper IDs. Keep only song references.
    this.queue = this.queue.filter((x) => x.id < this.size)
    this.history = this.history.filter((id) => id < this.size)
    this.bumperCount = count
    this.lastBumper = null
    this.schedule(every)
    this.fill()
  }
  schedule(every) {
    if (!Number.isSafeInteger(every) || every < 0)
      throw Error('Enter a whole number of songs, or 0 to turn scheduling off.')
    if (every && !this.bumperCount) throw Error('Choose a bumper folder first.')
    this.bumperEvery = every
    this.songsSinceBumper = 0
  }
  // Only natural end-of-file events count. Leave the next song in place during a bumper.
  finish() {
    if (this.bumperEvery && this.current !== null && this.current < this.size) {
      this.songsSinceBumper++
      if (this.songsSinceBumper >= this.bumperEvery) {
        this.songsSinceBumper = 0
        if (this.queue[0]?.id < this.size) {
          let id = this.size + Math.floor(Math.random() * this.bumperCount)
          if (id === this.lastBumper) id = this.size + ((id - this.size + 1) % this.bumperCount)
          this.select(id)
          return
        }
      }
    }
    this.next()
  }
  setAuto(enabled) {
    this.auto = enabled
    if (!enabled) this.queue = this.queue.filter((x) => !x.random)
    this.fill()
  }
  add(id) {
    const match = this.queue.findIndex((x) => x.random && x.id === id)
    if (match >= 0) this.queue.splice(match, 1)
    const index = this.queue.findIndex((x) => x.random)
    this.queue.splice(index < 0 ? this.queue.length : index, 0, { id, key: ++this.sequence })
    if (this.choose) this.replan()
    else this.fill()
  }
  edit(key, action) {
    const index = this.queue.findIndex((x) => x.key === key)
    if (index < 0) return
    const [item] = this.queue.splice(index, 1)
    if (action === 'promote') this.queue.unshift({ id: item.id, key: item.key, random: false })
    if ((this.choose || !item.random) && action !== 'jump') this.replan()
    else this.fill()
    return item.id
  }
  select(id, queued = false) {
    if (this.started && this.current !== null) {
      this.history.push(this.current)
      // Keep the last 100 of each kind in playback order. Even back-to-back
      // bumpers must never evict songs needed by a 100-song rotation rule.
      const music = this.current < this.size
      let count = 0
      for (let i = this.history.length - 1; i >= 0; i--) {
        if ((this.history[i] < this.size) !== music) continue
        if (++count > 100) {
          this.history.splice(i, 1)
          break
        }
      }
    }
    this.current = id ?? null
    if (id != null && id >= this.size) {
      this.lastBumper = id
      this.songsSinceBumper = 0
    }
    this.started = id != null
    if (this.size > 1 && this.queue[0]?.random && this.queue[0].id === id) this.queue.shift()
    if (this.choose && !queued && id < this.size) this.replan()
    else this.fill()
  }
  next() {
    this.select(this.queue.shift()?.id, true)
  }
  previous() {
    if (!this.history.length) return
    if (this.current !== null) this.queue.unshift({ id: this.current, key: ++this.sequence })
    this.started = false
    this.select(this.history.pop())
  }
}
