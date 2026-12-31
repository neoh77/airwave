const $ = (s) => document.querySelector(s)
const icon = (name) => `<i data-icon="${name}"></i>`
const transport = {
  play: 'M6 4Q6 2 8 3L21 11Q23 12 21 13L8 21Q6 22 6 20Z',
  pause: 'M5 4H10V20H5ZM14 4H19V20H14Z',
  'skip-back': 'M4 4H7V20H4ZM20 4V20L7 12Z',
  'skip-forward': 'M17 4H20V20H17ZM4 4L17 12L4 20Z',
}
function icons(root = document) {
  for (const el of root.querySelectorAll('i[data-icon]')) {
    const name = el.dataset.icon
    if (transport[name])
      el.outerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${transport[name]}"/></svg>`
    else el.style.setProperty('--icon', `url(/icons/${name}.svg)`)
  }
}
icons()
const artCache = new Map()
function artwork(id) {
  const key = id % 10
  if (artCache.has(key)) return artCache.get(key)
  const canvas = document.createElement('canvas')
  const w = 480
  canvas.width = canvas.height = w
  const c = canvas.getContext('2d')
  let seed = 95 + key
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const palettes = [
    ['#ba5261', '#ff925d', '#ffcb75', '#ffefa7', '#b1514a', '#672f42', '#251f30', '#0e1420'],
    ['#241446', '#a85fd9', '#ff9dd9', '#ffdadb', '#9147ac', '#632975', '#341846', '#160f28'],
    ['#0a264b', '#277baf', '#b9e8ed', '#eafafa', '#4181ad', '#235680', '#142c54', '#101733'],
    ['#161346', '#913797', '#fb7587', '#ffe2be', '#bd4086', '#552774', '#252354', '#130e31'],
    ['#1e586a', '#7bb6b1', '#ffe4c7', '#fffde2', '#549999', '#256673', '#234456', '#102635'],
    ['#384638', '#a8b489', '#e7d9a8', '#fff0c2', '#73886b', '#476052', '#233e33', '#102521'],
  ]
  const p = palettes[key % palettes.length]
  const sky = c.createLinearGradient(0, 0, 0, w * 0.62)
  sky.addColorStop(0, p[0])
  sky.addColorStop(0.59, p[1])
  sky.addColorStop(1, p[2])
  c.fillStyle = sky
  c.fillRect(0, 0, w, w)
  const sun = key === 0 ? 254 : 85 + rand() * 310
  c.fillStyle = p[3]
  c.shadowBlur = 48
  c.shadowColor = p[2]
  c.beginPath()
  c.arc(
    sun,
    key === 0 ? 184 : 100 + rand() * 100,
    key === 0 ? 61 : 35 + rand() * 78,
    0,
    Math.PI * 2,
  )
  c.fill()
  c.shadowBlur = 0
  for (let i = 0; i < 110; i++) {
    c.fillStyle = rand() > 0.5 ? '#ffd4ad18' : '#7633480d'
    c.fillRect(rand() * 550 - 100, rand() * 245, rand() * 200, rand() * 4)
  }
  for (let j = 0; j < 8; j++) {
    c.fillStyle = p[4 + Math.floor(j / 2)]
    c.globalAlpha = j % 2 ? 1 : 0.66
    const phase = rand() * 10
    let noise = 0
    for (let x = 0; x < w; x++) {
      noise = noise * 0.95 + (rand() - 0.5) * 6
      const edge = Math.abs(x - 240) / 240
      const y =
        236 +
        j * 31 +
        noise +
        16 * Math.sin(x / 48 + phase) +
        6 * Math.sin(x / 16 + phase) -
        edge * (55 + j * 6)
      if (key === 3) {
        if (x % 21 === 0) c.fillRect(x, y - rand() * 110, 22, 480)
      } else {
        c.fillRect(x, y, 1, 480)
        if (j >= 6 && rand() < 0.17) {
          const h = rand() * rand() * 64 + 10
          for (let k = 0; k < h; k++) c.fillRect(x - k * 0.18, y - h + k, k * 0.36 + rand() * 3, 2)
        }
      }
    }
  }
  const image = c.getImageData(0, 0, w, w)
  for (let i = 0; i < image.data.length; i += 4) {
    const grain = (rand() - 0.5) * 24
    for (let k = 0; k < 3; k++) image.data[i + k] += grain
  }
  c.putImageData(image, 0, 0)
  const url = canvas.toDataURL('image/jpeg', 0.92)
  artCache.set(key, url)
  return url
}
for (let i = 0; i < 106; i++) {
  const bar = document.createElement('b')
  const amp = Math.abs(Math.sin(i * 0.135) * 0.63 + Math.cos(i * 0.26) * 0.37)
  bar.style.height = `${5 + (11 + amp * 80) * (0.36 + Math.random() * 0.64)}%`
  bar.style.opacity = 0.42 + Math.random() * 0.57
  bar.style.animationDelay = `-${Math.random() * 2}s`
  $('#wave').append(bar)
}
let state = {},
  library = [],
  showingBumpers = false,
  menu = null,
  unmute = 70,
  toastTimer,
  request = 0,
  limit = 80
const escape = (text) =>
  String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const time = (n) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`
function toast(text) {
  $('#toast').textContent = text
  $('#toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 2200)
}
function cover(id) {
  const url = library[id]?.hasCover ? `/cover?id=${id}&v=${state.revision}` : artwork(id)
  return `<img loading="lazy" alt="" src="${url}" data-id="${id}">`
}
document.addEventListener(
  'error',
  (e) => {
    if (e.target instanceof HTMLImageElement && !e.target.src.startsWith('data:'))
      e.target.src = artwork(+e.target.dataset.id)
  },
  true,
)
function row(track, index, item) {
  const { id, title, artist, album, duration } = track
  const active = !item && !state.presenter.live && id === state.current
  const key = item ? `data-key="${item.key}"` : `data-id="${id}"`
  return `<div class="track ${active ? 'current' : ''}">
    <span class="num">${active ? icon('audio-lines') : index + 1}</span>
    <button class="song" data-action="${item ? 'jump' : 'select'}" ${key} title="Play ${escape(title)} now">
      ${cover(id)}<span>${escape(title)}<small>${item?.relaxed ? `Rotation relaxed: ${escape(item.relaxed)}` : track.voiceKey ? `AI · ${escape(artist)}` : track.bumper ? 'Station bumper' : escape(artist)}</small></span>
    </button>
    ${item ? '' : `<span class="album">${escape(album)}</span>`}
    <time>${time(duration)}</time>
    ${
      item
        ? `<button class="edit" data-action="edit" ${key} aria-label="Options for ${escape(title)}">${icon('ellipsis')}</button>`
        : `<button class="add" data-action="add" ${key} title="Add to queue" aria-label="Queue ${escape(title)}">${icon('plus')}</button>`
    }
    ${item && menu === item.key ? `<div class="menu"><button data-action="promote" ${key}>Play next</button><button data-action="remove" ${key}>Remove</button></div>` : ''}
  </div>`
}
function renderLibrary() {
  const folder = showingBumpers ? state.bumperFolder : state.folder
  $('#source span').textContent = folder
    ? folder.split('/').pop() || '/'
    : showingBumpers
      ? 'Set folder'
      : 'Demo library'
  $('#source').title = folder || 'Choose a folder'
  $('#music').setAttribute('aria-pressed', !showingBumpers)
  $('#bumpers').setAttribute('aria-pressed', showingBumpers)
  $('#schedule').hidden = !showingBumpers || !state.bumperCount
  $('#voiceTools').hidden = !showingBumpers || !state.voices
  if ($('#studio').open) renderApproved()
  $('#search').placeholder = showingBumpers
    ? 'Search bumpers...'
    : 'Search songs, artists, albums...'
  const items = showingBumpers ? library.slice(state.size) : library.slice(0, state.size)
  const q = $('#search').value.trim().toLowerCase()
  const results = q
    ? items.filter((t) => [t.title, t.artist, t.album].some((s) => s.toLowerCase().includes(q)))
    : items
  $('#count').textContent = items.length
  const empty = showingBumpers
    ? 'Choose “Set folder” to add recorded bumpers, or use AI station IDs when available.'
    : 'Choose a folder in station settings.'
  $('#library').innerHTML =
    results
      .slice(0, limit)
      .map((t, i) => row(t, i))
      .join('') || `<div class="empty">${items.length ? 'No matches' : empty}</div>`
  if (results.length > limit)
    $('#library').insertAdjacentHTML(
      'beforeend',
      '<button class="empty" data-action="more">Show more</button>',
    )
  icons($('#library'))
}
function renderQueue() {
  $('#queue').innerHTML =
    state.queue.map((x, i) => row(library[x.id], i, x)).join('') ||
    '<div class="empty">Add songs from your library or turn on Auto DJ.</div>'
  icons($('#queue'))
  const seconds = state.queue.reduce((n, x) => n + library[x.id].duration, 0)
  const duration = seconds < 60 ? `${Math.round(seconds)} sec` : `${Math.round(seconds / 60)} min`
  const noun = state.queue.some((x) => library[x.id].bumper) ? 'track' : 'song'
  $('#total').textContent =
    `${state.queue.length} ${noun}${state.queue.length === 1 ? '' : 's'} · ${duration}`
  $('#auto').setAttribute('aria-checked', state.auto)
}
function shade(input) {
  input.style.setProperty('--value', `${(100 * input.value) / (+input.max || 1)}%`)
}
const monitor = new Audio()
monitor.volume = 0.7
// Only a local gesture can opt this tab into audio. A remote operator
// pressing Play must never turn on speakers in every open dashboard.
let listening = false
let optedOut = false
let monitorError = ''
function showMonitor() {
  const button = $('#listen')
  button.textContent = listening ? 'Stop listening' : 'Listen'
  button.disabled = !listening && !state.playing
  const status =
    monitorError ||
    (!state.playing
      ? state.started
        ? 'Station paused'
        : 'Press Play to start'
      : !listening
        ? 'Browser audio off'
        : !monitor.volume
          ? 'Browser muted'
          : monitor.paused || monitor.readyState < 3
            ? 'Connecting audio…'
            : 'Listening in this browser')
  if ($('#monitorStatus').textContent !== status) $('#monitorStatus').textContent = status
}
function stopListening() {
  listening = false
  monitorError = ''
  monitor.removeAttribute('src')
  monitor.load()
  showMonitor()
}
function monitorFailed(message) {
  stopListening()
  monitorError = message
  showMonitor()
}
monitor.onplaying = monitor.onwaiting = showMonitor
monitor.onerror = monitor.onended = () => {
  if (monitor.hasAttribute('src')) monitorFailed('Audio disconnected. Click Listen to retry.')
}
async function startListening() {
  if (!state.stream || monitor.hasAttribute('src')) return
  listening = true
  optedOut = false
  monitorError = ''
  showMonitor()
  // The mount does not exist until the first encoder packets reach Icecast.
  if (state.stream.status !== 'Connected') return
  monitor.src = state.stream.url
  try {
    await monitor.play()
  } catch (e) {
    if (e.name !== 'AbortError' && monitor.hasAttribute('src'))
      monitorFailed(
        e.name === 'NotAllowedError'
          ? 'Browser blocked audio. Click Listen.'
          : 'Cannot play audio. Check the stream URL.',
      )
  }
}
$('#listen').onclick = () => {
  if (listening) {
    optedOut = true
    return stopListening()
  }
  if (!monitor.volume) setVolume(unmute)
  else startListening()
}
function setVolume(value) {
  if (!state.stream) return run('volume', { value })
  monitor.volume = value / 100
  if (value && state.playing) startListening()
  update({ ...state })
}
function renderActivity(presenter) {
  const bar = $('#aiActivity')
  const activity = presenter.activity
  bar.hidden = !activity || (!presenter.available && !presenter.config.enabled)
  if (bar.hidden) return
  const { stage, message, elapsed, nextId, steps = [] } = activity
  const target = library[nextId]
  const label = target ? `${target.title} · ${target.artist}` : ''
  bar.dataset.stage = stage
  if ($('#aiMessage').textContent !== message) $('#aiMessage').textContent = message
  $('#aiElapsed').textContent =
    elapsed == null ? '' : `${stage === 'ready' ? 'Prepared in ' : ''}${time(elapsed)}`
  $('#aiTarget').textContent = label ? `Next song: ${label}` : presenter.live?.text || message
  const list = $('#aiSteps')
  if (list.dataset.steps !== JSON.stringify(steps)) {
    list.dataset.steps = JSON.stringify(steps)
    list.replaceChildren(
      ...steps.map((step) => {
        const item = document.createElement('li')
        item.textContent = step
        return item
      }),
    )
  }
}
function update(next) {
  const old = state
  const stream = next.stream
  $('#stream').hidden = !stream
  if (old.stream?.url !== stream?.url && listening) stopListening()
  if (stream) {
    next.volume = Math.round(monitor.volume * 100)
    $('#mount').href = $('#mount').textContent = stream.url
    $('#connection').textContent = `Icecast: ${stream.status}`
  }
  state = next
  if (programDialog.open && old.revision !== next.revision) {
    programDialog.close()
    toast('Library changed. Reopen music programming.')
  }
  $('#analysisStatus').textContent = next.analysis || 'Analysis idle'
  if (
    $('#programDialog').open &&
    next.analysis !== old.analysis &&
    next.analysis?.startsWith('Analyzed')
  )
    readProgramming()
      .then(() => showSong(false))
      .catch(programError)
  if (stream) {
    if (listening && stream.status === 'Connected' && !monitor.hasAttribute('src')) startListening()
    showMonitor()
  }
  const changed = old.revision !== next.revision
  $('#showTitle').textContent = next.show ? `${next.show.title} · ${next.show.name}` : ''
  $('#listeners').textContent = !next.studio.stats
    ? ''
    : next.listeners
      ? `${next.listeners.count} listening · Peak ${next.listeners.peak}`
      : 'Listener count unavailable'
  $('#review').hidden = !next.studio.requests
  $('#review').textContent = `Requests (${next.requests.length})`
  if (changed || JSON.stringify(old.requests) !== JSON.stringify(next.requests)) renderRequests()
  const current = next.emergency || library[next.current]
  const presenter = next.presenter
  renderActivity(presenter)
  const intro = presenter.live
  $('#presenterBar').hidden = !presenter.available && !presenter.config.enabled
  $('#presenterStatus').textContent = intro
    ? 'On mic'
    : !presenter.config.enabled
      ? 'Off'
      : presenter.status ||
        `Due in ${presenter.remaining} song${presenter.remaining === 1 ? '' : 's'}`
  $('#onMic').hidden = !intro
  $('#onMic').textContent = intro?.text || ''
  if (changed) {
    $('#search').value = ''
    menu = null
    limit = 80
  }
  if (changed || old.bumperEvery !== next.bumperEvery) $('#every').value = next.bumperEvery
  const remaining = next.bumperEvery - next.songsSinceBumper
  $('#upcoming').hidden = !next.bumperEvery
  $('#upcoming').textContent =
    `Auto bumper after ${remaining} more song${remaining === 1 ? '' : 's'}`
  if (
    changed ||
    old.current !== next.current ||
    old.emergency?.id !== next.emergency?.id ||
    !!old.presenter?.live !== !!intro
  ) {
    $('#art').innerHTML = current && !next.emergency ? cover(current.id) : ''
    $('#title').textContent = intro
      ? `${intro.name} · AI presenter`
      : current?.title || 'Queue empty'
    $('#artist').textContent = intro
      ? `${intro.mixed ? 'Playing' : 'Next'}: ${current.title}`
      : current?.bumper
        ? 'Station bumper'
        : current?.artist || 'Choose a song to play'
    const duration = intro && !intro.mixed ? intro.duration : current?.duration || 0
    $('#duration').textContent = time(duration)
    $('#seek').max = duration
    renderLibrary()
  }
  if (changed || old.auto !== next.auto || JSON.stringify(old.queue) !== JSON.stringify(next.queue))
    renderQueue()
  $('#play').disabled =
    next.current === null && !next.queue.length && !(next.folder && next.studio.fallback)
  $('#stopStation').disabled = !next.started
  $('[data-action="next"]').disabled = !intro && !next.emergency && !next.queue.length
  $('[data-action="previous"]').disabled = !current && !next.history.length
  $('#seek').disabled = !next.started || !!next.error
  const live = next.playing && (!stream || stream.status === 'Connected')
  $('#status').textContent = live ? 'On air' : 'Off air'
  $('#status').classList.toggle('live', live)
  $('#wave').classList.toggle('live-wave', next.playing)
  if (old.playing !== next.playing) {
    $('#play').dataset.action = next.playing ? 'pause' : 'play'
    $('#play').ariaLabel = next.playing ? 'Pause' : 'Play'
    $('#play').innerHTML = icon($('#play').dataset.action)
    icons($('#play'))
  }
  for (const input of [$('#volume'), $('#seek')]) {
    if (!input.matches(':active')) {
      input.value = input.id === 'volume' ? next.volume : next.position
      shade(input)
    }
  }
  if (old.volume !== next.volume) {
    $('#mute').innerHTML = icon(next.volume ? 'volume-2' : 'volume-x')
    icons($('#mute'))
    $('#mute').ariaLabel = next.volume ? 'Mute' : 'Unmute'
  }
  $('#elapsed').textContent = time(+$('#seek').value)
  $('#recovery').hidden = !next.recovery
  if ($('#recovery').textContent !== next.recovery) $('#recovery').textContent = next.recovery || ''
  $('#error').hidden = !next.error && !next.scanning && !next.bumperWarning && !stream?.warning
  $('#error').textContent = next.scanning
    ? 'Scanning audio folder…'
    : next.error || stream?.warning || next.bumperWarning
}
async function refresh() {
  const ticket = ++request
  try {
    const next = await (await fetch('/state')).json()
    const songs =
      next.revision === state.revision
        ? library
        : (
            await Promise.all(
              ['/library', '/bumpers'].map(async (path) => (await fetch(path)).json()),
            )
          ).flat()
    if (ticket !== request) return
    library = songs
    update(next)
  } catch (e) {
    $('#aiActivity').hidden = true
    $('#error').hidden = false
    $('#error').textContent = 'Station disconnected. Reconnecting…'
    console.error(e)
  }
}
async function command(action, data = {}) {
  const res = await fetch('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, version: state.revision, ...data }),
  })
  if (!res.ok) throw Error((await res.json()).error || 'Command failed')
  await refresh()
}
const run = (...args) => command(...args).catch((e) => toast(e.message))
document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-action]')
  if (!button) return
  const { action, key, id } = button.dataset
  if (action === 'edit') {
    menu = menu === +key ? null : +key
    renderQueue()
    return
  }
  if (action === 'more') {
    limit += 80
    renderLibrary()
    return
  }
  menu = null
  try {
    const playHere =
      state.stream && !optedOut && !listening && ['play', 'select', 'jump'].includes(action)
    const waitForMount = playHere && state.stream.status !== 'Connected'
    if (playHere && !waitForMount) startListening()
    await command(action, { key: +key, id: +id })
    if (waitForMount && !optedOut) startListening()
    if (action === 'add') toast('Added to queue')
    if (key) renderQueue()
  } catch (e) {
    toast(e.message)
  }
})
$('#search').oninput = () => {
  limit = 80
  renderLibrary()
  $('#library').scrollTop = 0
}
$('#auto').onclick = () => run('auto', { value: !state.auto })
for (const tab of document.querySelectorAll('.libraries button')) {
  tab.onclick = () => {
    showingBumpers = tab.id === 'bumpers'
    $('#search').value = ''
    $('#search').oninput()
  }
}
$('#schedule').onsubmit = async (e) => {
  e.preventDefault()
  try {
    const value = $('#every').valueAsNumber
    await command('schedule', { value })
    toast(value ? `Bumper every ${value} song${value === 1 ? '' : 's'}` : 'Automatic bumpers off')
  } catch (error) {
    toast(error.message)
  }
}
$('#mute').onclick = () => {
  if (state.volume) unmute = state.volume
  setVolume(state.volume ? 0 : unmute)
}
for (const input of document.querySelectorAll('input[type=range]')) {
  input.oninput = () => {
    shade(input)
    if (input.id === 'seek') $('#elapsed').textContent = time(+input.value)
    else if (state.stream) monitor.volume = +input.value / 100
  }
  input.onchange = () =>
    input.id === 'volume' ? setVolume(+input.value) : run('seek', { value: +input.value })
}
const description = $('#announcerDescription')
description.oninput = () => {
  $('#personalityCount').textContent = `${description.value.length} / 400`
}
$('#personalityForm').onsubmit = async (event) => {
  event.preventDefault()
  $('#savePersonality').disabled = true
  try {
    await command('announcerDescription', { value: description.value })
    $('#stationDialog').close()
    toast(description.value.trim() ? 'Announcer personality saved' : 'Using personality presets')
  } catch (error) {
    $('#personalityError').textContent = error.message
  } finally {
    $('#savePersonality').disabled = false
  }
}
for (const button of document.querySelectorAll('.settings'))
  button.onclick = () => {
    const folder = showingBumpers ? state.bumperFolder : state.folder
    $('#folders label').textContent = showingBumpers ? 'Bumpers folder' : 'Music folder'
    $('#folders p').textContent = showingBumpers
      ? 'Choose a separate folder on the station computer, outside the music folder. Scanning replaces queued bumpers and preserves songs.'
      : 'Enter a folder path on the station computer. Airwave scans subfolders, stops playback and resets the queue.'
    $('#path').placeholder = showingBumpers ? '/home/me/Bumpers' : '/home/me/Music'
    $('#path').value = folder || ''
    $('#demo').textContent = showingBumpers ? 'Remove library' : 'Use demo library'
    $('#demo').disabled = showingBumpers && !folder
    $('#warning').textContent = ''
    $('#save').textContent = folder ? 'Rescan folder' : 'Scan folder'
    description.value = state.presenter.description || ''
    description.oninput()
    $('#personalityError').textContent = ''
    $('#personalityMode').textContent =
      state.studio.mode === 'template' || !state.ollamaAvailable
        ? 'Choose an Ollama mode in Broadcast settings to hear this description.'
        : 'Try it after saving: Broadcast settings → Preview break privately.'
    $('dialog').showModal()
  }
$('#close').onclick = () => $('dialog').close()
$('#demo').onclick = () => load('')
$('#folders').onsubmit = (e) => {
  e.preventDefault()
  if (!$('#path').value.trim()) $('#warning').textContent = 'Enter a folder path.'
  else load($('#path').value)
}
async function load(value) {
  $('#save').disabled = $('#demo').disabled = true
  $('#warning').textContent = 'Scanning…'
  try {
    await command(showingBumpers ? 'loadBumpers' : 'load', { value })
    $('dialog').close()
  } catch (e) {
    $('#warning').textContent = e.message
  } finally {
    $('#save').disabled = $('#demo').disabled = false
  }
}
function renderRequests() {
  const pending = $('#pending')
  pending.textContent = state.requests.length ? '' : 'No pending requests.'
  for (const { key, id } of state.requests) {
    const track = library[id]
    const row = document.createElement('div')
    row.className = 'actions'
    const text = document.createElement('span')
    text.textContent = `${track.title} · ${track.artist}`
    row.append(text)
    for (const [action, label] of [
      ['acceptRequest', 'Queue'],
      ['declineRequest', 'Decline'],
    ]) {
      const button = document.createElement('button')
      button.textContent = label
      button.onclick = () => run(action, { key })
      row.append(button)
    }
    pending.append(row)
  }
}
$('#review').onclick = () => $('#moderation').showModal()
$('#closeReview').onclick = () => $('#moderation').close()
const broadcastForm = $('#broadcastForm')
function addShift(show = {}) {
  const row = $('#shiftTemplate').content.firstElementChild.cloneNode(true)
  const select = row.querySelector('select')
  for (const [id, label] of Object.entries(state.voices || {})) select.add(new Option(label, id))
  for (const field of row.querySelectorAll('[name]')) {
    if (show[field.name]) field.value = show[field.name]
  }
  row.querySelector('button').onclick = () => {
    row.remove()
    previewHosts()
  }
  $('#shifts').append(row)
  previewHosts()
}
function previewHosts() {
  const host = $('#previewHost')
  const selected = host.value
  host.replaceChildren(new Option(state.presenter.config.name + ' · Default', '-1'))
  document.querySelectorAll('#shifts .shift').forEach((row, i) => {
    host.add(new Option(row.querySelector('[name=name]').value || `Show ${i + 1}`, String(i)))
  })
  if (selected && Number(selected) < host.options.length - 1) host.value = selected
}
$('#shifts').onchange = previewHosts
let modelRequest
async function loadModels() {
  const { mode, model } = broadcastForm.elements
  const saved = state.studio.model
  model.replaceChildren(new Option('Server default', ''))
  if (saved) model.add(new Option(saved, saved))
  model.value = saved
  for (const option of mode.options)
    option.disabled = option.value !== 'template' && !state.ollamaAvailable
  mode.onchange = () => {
    model.disabled = mode.value === 'template'
  }
  mode.onchange()
  const help = $('#ollamaHelp')
  help.textContent = state.ollamaAvailable
    ? 'Checking Ollama…'
    : 'Set OLLAMA_URL to connect a local model.'
  if (!state.ollamaAvailable) return
  const token = (modelRequest = Symbol())
  try {
    const res = await fetch('/models')
    if (!res.ok) throw Error()
    const names = await res.json()
    if (token !== modelRequest) return
    for (const name of names) if (name !== saved) model.add(new Option(name, name))
    help.textContent = names.length
      ? 'Full breaks send song and host details to Ollama for phrasing. Allow 20–30 seconds of speech.'
      : 'No models installed. Airwave will use templates.'
  } catch {
    if (token === modelRequest) help.textContent = 'Ollama unavailable. Airwave will use templates.'
  }
}
$('#addShift').onclick = () => addShift()
$('#openBroadcast').onclick = () => {
  $('#shifts').replaceChildren()
  const fields = broadcastForm.elements
  for (const [key, value] of Object.entries(state.studio)) {
    if (key === 'shows') continue
    const field = fields.namedItem(key)
    if (field.type === 'checkbox') field.checked = value
    else field.value = value
  }
  $('#mixing').disabled = !state.stream
  $('#backupStatus').textContent =
    `Keep the latest seven backups. ${state.lastBackup ? 'Last backup: ' + new Date(state.lastBackup).toLocaleString() : 'No scheduled backup recorded.'}`
  fields.requests.disabled = !state.requestPort && !state.studio.requests
  const link = new URL(location.origin)
  if (state.requestPort) link.port = state.requestPort
  $('#requestHelp').textContent = state.requestPort
    ? `Share ${link.href} if reachable by listeners. Requests require approval.`
    : 'Set REQUEST_PORT to open a separate request page.'
  $('#shiftHelp').textContent =
    `Times in ${state.presenter.config.timezone}. Shows change the host during playback. Enable AI presenter for speech.`
  $('#addShift').disabled = !state.presenter.available
  for (const show of state.studio.shows) addShift(show)
  previewHosts()
  loadModels()
  $('#previewBreak').disabled = !state.presenter.available
  $('#broadcastError').textContent = ''
  $('#broadcastDialog').showModal()
}
$('#closeBroadcast').onclick = () => $('#broadcastDialog').close()
function broadcastValue() {
  const value = {}
  for (const key of Object.keys(state.studio)) {
    if (key === 'shows') continue
    const field = broadcastForm.elements.namedItem(key)
    value[key] =
      field.type === 'checkbox'
        ? field.checked
        : field.type === 'number'
          ? field.valueAsNumber
          : field.value
  }
  value.shows = Array.from(document.querySelectorAll('#shifts .shift'), (row) =>
    Object.fromEntries(Array.from(row.querySelectorAll('[name]'), (f) => [f.name, f.value])),
  )
  return value
}
let previewRequest
function clearBreak() {
  previewRequest = null
  $('#breakStatus').textContent = ''
  const audio = $('#breakAudio')
  audio.hidden = true
  if (audio.hasAttribute('src')) {
    audio.pause()
    URL.revokeObjectURL(audio.src)
    audio.removeAttribute('src')
    audio.load()
  }
  $('#previewBreak').disabled = !state.presenter.available
}
$('#broadcastDialog').onclose = clearBreak
broadcastForm.oninput = clearBreak
$('#previewBreak').onclick = async () => {
  if (!broadcastForm.reportValidity()) return
  clearBreak()
  const token = (previewRequest = Symbol())
  $('#previewBreak').disabled = true
  $('#breakStatus').textContent = 'Preparing a private preview…'
  try {
    const response = await fetch('/break-preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: broadcastValue(), shift: Number($('#previewHost').value) }),
    })
    const result = await response.json()
    if (token !== previewRequest) return
    if (!response.ok) throw Error(result.error)
    const bytes = Uint8Array.from(atob(result.audio), (c) => c.charCodeAt(0))
    $('#breakAudio').src = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))
    $('#breakAudio').hidden = false
    $('#breakStatus').textContent = `${result.source}: ${result.text}`
  } catch (e) {
    if (token === previewRequest) $('#breakStatus').textContent = e.message
  } finally {
    if (token === previewRequest) $('#previewBreak').disabled = false
  }
}
broadcastForm.onsubmit = async (event) => {
  event.preventDefault()
  const value = broadcastValue()
  try {
    await command('studio', { value })
    $('#broadcastDialog').close()
    toast('Broadcast settings saved')
  } catch (e) {
    $('#broadcastError').textContent = e.message
  }
}
const presenterForm = $('#presenterForm')
$('#openPresenter').onclick = () => {
  const fields = presenterForm.elements
  fields.voice.replaceChildren()
  for (const [id, label] of Object.entries(state.voices ?? {}))
    fields.voice.add(new Option(label, id))
  for (const [key, value] of Object.entries(state.presenter.config)) {
    const field = fields.namedItem(key)
    if (field.type === 'checkbox') field.checked = value
    else field.value = value
  }
  $('#presenterError').textContent = ''
  $('#presenterDialog').showModal()
}
$('#closePresenter').onclick = () => $('#presenterDialog').close()
$('#localZone').onclick = () => {
  presenterForm.elements.timezone.value = Intl.DateTimeFormat().resolvedOptions().timeZone
}
presenterForm.onsubmit = async (e) => {
  e.preventDefault()
  const value = {}
  for (const field of presenterForm.elements) {
    if (!field.name) continue
    value[field.name] =
      field.type === 'checkbox'
        ? field.checked
        : field.type === 'number'
          ? field.valueAsNumber
          : field.value
  }
  try {
    await command('presenter', { value })
    $('#presenterDialog').close()
    toast(value.enabled ? 'AI presenter enabled' : 'AI presenter off')
  } catch (e) {
    $('#presenterError').textContent = e.message
  }
}
const studio = $('#studio')
const sample = $('#sample')
let previewInput
function resetPreview() {
  previewInput = null
  $('#approve').disabled = true
  $('#voiceStatus').textContent = ''
  sample.hidden = true
  if (sample.hasAttribute('src')) {
    sample.pause()
    URL.revokeObjectURL(sample.src)
    sample.removeAttribute('src')
    sample.load()
  }
}
function renderApproved() {
  const list = $('#approved')
  list.replaceChildren()
  for (const { voiceKey, script, artist } of library.filter((t) => t.voiceKey)) {
    const row = document.createElement('div')
    row.className = 'actions'
    const edit = document.createElement('button')
    edit.type = 'button'
    edit.textContent = `${artist}: ${script.text}`
    edit.onclick = () => {
      resetPreview()
      $('#script').value = script.text
      $('#voice').value = script.voice
      $('#speed').value = script.speed
      $('#script').focus()
    }
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.textContent = 'Remove'
    remove.onclick = async () => {
      if (
        !confirm(
          'Remove this ID from rotation? This clears queued bumpers and resets the countdown.',
        )
      )
        return
      try {
        await command('removeVoice', { key: voiceKey })
      } catch (e) {
        $('#voiceStatus').textContent = e.message
      }
    }
    row.append(edit, remove)
    list.append(row)
  }
}
$('#openVoice').onclick = () => {
  if (!$('#voice').options.length)
    for (const [id, label] of Object.entries(state.voices)) $('#voice').add(new Option(label, id))
  renderApproved()
  studio.showModal()
}
$('#closeVoice').onclick = () => studio.close()
studio.onclose = resetPreview
$('#voiceForm').oninput = resetPreview
$('#voiceForm').onsubmit = async (event) => {
  event.preventDefault()
  resetPreview()
  const input = { text: $('#script').value, voice: $('#voice').value, speed: +$('#speed').value }
  previewInput = input
  $('#preview').disabled = true
  $('#voiceStatus').textContent = 'Generating private preview…'
  try {
    const res = await fetch('/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
    if (!res.ok) throw Error((await res.json()).error)
    const blob = await res.blob()
    if (previewInput !== input) return
    sample.src = URL.createObjectURL(blob)
    sample.hidden = false
    $('#voiceStatus').textContent =
      res.headers.get('X-Voice-Cache') === 'hit'
        ? 'Cached preview ready.'
        : 'Preview ready. Check the pronunciation before adding.'
    $('#approve').disabled = false
  } catch (e) {
    if (previewInput === input) $('#voiceStatus').textContent = e.message
  } finally {
    $('#preview').disabled = false
  }
}
$('#approve').onclick = async () => {
  $('#approve').disabled = true
  try {
    await command('approveVoice', previewInput)
    studio.close()
    $('#search').value = ''
    renderLibrary()
    toast('Station ID added to Bumpers')
  } catch (e) {
    $('#voiceStatus').textContent = e.message
    $('#approve').disabled = !previewInput
  }
}
const programDialog = $('#programDialog')
const songChoice = $('#songChoice')
const rules = $('#savedRules')
const notice = $('#programNotice')
let programData
function programError(e) {
  notice.textContent = e.message
}
async function readProgramming() {
  const data = await (await fetch('/programming')).json()
  if (data.revision !== state.revision) throw Error('Library changed. Reopen music programming.')
  programData = data
}
function showSong(reset = true) {
  const track = library[+songChoice.value]
  const song = programData.songs[+songChoice.value]
  if (!song || !track) return
  const fields = $('#songForm').elements
  if (reset) {
    fields.cue.value = song.cue ?? ''
    fields.rating.value = song.rating ?? 0
    fields.cue.max = track.duration
  }
  $('#features').textContent = [
    track.genre,
    track.year,
    song.bpm && `${song.bpm} BPM`,
    song.key,
    song.energy != null && `Energy ${song.energy}/100`,
    song.lufs != null && `${song.lufs} LUFS · ${song.peak} dBTP`,
    song.confident ? `Estimated vocal ${song.intro}s` : 'Vocal entrance uncertain',
    song.played && `Played ${new Date(song.played).toLocaleString()}`,
  ]
    .filter(Boolean)
    .join(' · ')
}
function showRules(name = '') {
  rules.replaceChildren(
    new Option('New playlist', ''),
    ...programData.playlists.map((p) => new Option(p.name, p.name)),
  )
  rules.value = name
  rules.onchange()
}
rules.onchange = () => {
  const rule = programData.playlists.find((p) => p.name === rules.value)
  for (const key of ['name', 'genre', 'decade', 'rating', 'before'])
    $('#playlistForm').elements.namedItem(key).value = rule?.[key] || ''
  $('#matches').textContent = ''
}
songChoice.onchange = () => showSong()
$('#closeProgram').onclick = () => programDialog.close()
$('#openProgramming').onclick = async () => {
  try {
    await readProgramming()
    for (const [key, value] of Object.entries(programData.programming)) {
      const field = $('#programForm').elements[key]
      field[field.type === 'checkbox' ? 'checked' : 'value'] = value
    }
    songChoice.replaceChildren(
      ...library.slice(0, state.size).map((t) => new Option(`${t.artist} · ${t.title}`, t.id)),
    )
    $('#songForm').hidden = !state.size
    if (state.current != null && state.current < state.size) songChoice.value = state.current
    showSong()
    showRules()
    notice.textContent = ''
    programDialog.showModal()
  } catch (e) {
    toast(e.message)
  }
}
programDialog.onsubmit = async (e) => {
  e.preventDefault()
  const form = e.target
  const value = {}
  for (const field of form.elements) {
    if (!field.name) continue
    value[field.name] =
      field.type === 'checkbox'
        ? field.checked
        : field.type === 'number'
          ? field.name === 'cue' && !field.value
            ? null
            : +field.value
          : field.value
  }
  const action =
    form.id === 'programForm'
      ? 'programming'
      : form.id === 'songForm'
        ? 'annotate'
        : e.submitter.value
  const version = programData.revision
  try {
    if (action === 'previewPlaylist') {
      const res = await fetch('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, version, value }),
      })
      const result = await res.json()
      if (!res.ok) throw Error(result.error)
      $('#matches').textContent = result
        .map((id) => `${library[id].artist} · ${library[id].title}`)
        .join('\n')
      notice.textContent = `${result.length} matching tracks`
      return
    }
    await command(action, { version, value, id: +songChoice.value })
    await readProgramming()
    if (action === 'playlist' || action === 'deletePlaylist')
      showRules(action === 'playlist' ? value.name.trim() : '')
    showSong(false)
    notice.textContent =
      action === 'queuePlaylist'
        ? 'Matching songs queued'
        : action === 'deletePlaylist'
          ? 'Playlist deleted'
          : 'Saved'
  } catch (e) {
    programError(e)
  }
}
await refresh()
setInterval(refresh, 900)
