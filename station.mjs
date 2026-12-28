export class Station {
  auto = true
  queue = []
  history = []
  current = null
  sequence = 0
  started = false
  constructor(size) {
    this.size = size
    if (size) this.current = 0
    this.fill()
  }
  fill() {
    if (!this.auto || !this.size) return
    while (this.queue.length < 4) {
      const recent = [this.current, ...this.queue.map((x) => x.id)].slice(1 - this.size)
      let id = Math.floor(Math.random() * this.size)
      while (this.size > 1 && recent.includes(id)) id = (id + 1) % this.size
      this.queue.push({ id, key: ++this.sequence, random: true })
    }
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
    this.fill()
  }
  edit(key, action) {
    const index = this.queue.findIndex((x) => x.key === key)
    if (index < 0) return
    const [item] = this.queue.splice(index, 1)
    if (action === 'promote') this.queue.unshift({ ...item, random: false })
    this.fill()
    return item.id
  }
  select(id) {
    if (this.started && this.current !== null) this.history.push(this.current)
    if (this.history.length > 100) this.history.shift()
    this.current = id ?? null
    this.started = id != null
    if (this.size > 1 && this.queue[0]?.random && this.queue[0].id === id) this.queue.shift()
    this.fill()
  }
  next() {
    this.select(this.queue.shift()?.id)
  }
  previous() {
    if (!this.history.length) return
    if (this.current !== null) this.queue.unshift({ id: this.current, key: ++this.sequence })
    this.current = this.history.pop()
  }
}
