# Airwave roadmap

**Status:** Phases 1–8 are implemented. Target VM and
second-device LAN checks are still open.

The goal is a self-hosted radio station that runs in a Linux VM or container,
streams over the network, and can introduce songs with a locally generated
voice. The first milestone pairs Phases 1 and 2: get a station on the air
and listen from another device before adding the presenter.

## Starting point and constraints

Airwave uses Node.js to manage the library, manual queue, Auto DJ and
bumpers. The dashboard controls either local mpv playback or an FFmpeg
feed to Icecast. Keep local playback available throughout the transition.

- Target 2–4 vCPUs and 2–4 GB RAM for streaming and speech. Measure actual
  usage before publishing minimum requirements. A local language model may
  need more memory.
- Headless streaming must work without a GPU, sound card or desktop.
- Keep core playback and speech generation independent of cloud services
  after installation and model downloads.
- Start on a trusted LAN. Listeners should be able to play the stream
  without access to station controls, the filesystem or source credentials.

## Phase 1 — Icecast streaming

Icecast distributes the stream to listeners. Airwave needs an audio engine
to decode tracks, maintain a continuous feed and send it to Icecast.

- [x] Prototype Liquidsoap with Airwave supplying the next track. Compare
      it with an FFmpeg-based pipeline for CPU use, track transitions,
      playback controls, recovery and future voice mixing.
- [x] Choose the engine, codec, bitrate and stream URL. Document the decision.
- [x] Add a streaming output mode alongside local mpv playback. Keep Airwave
      in charge of queue order, Auto DJ and bumper timing.
- [x] Define how pause, seek, skip, volume and an empty queue affect the
      broadcast. Keep listener volume independent of station volume.
- [x] Add a dashboard listen button, stream URL and connection status.
      Account for listener buffering when displaying track information.
- [x] Reconnect after Icecast restarts and surface persistent failures.
- [ ] Verify playback from a second device across a real LAN.

**Engine decision:** Use FFmpeg for [128 kbps stereo MP3 over Icecast](README.md#icecast-streaming).
The Liquidsoap 2.4.7 prototype fetched track paths from a small Node HTTP
endpoint and successfully published to Icecast. Its early prefetch helps
transitions, and its built-in mixing and reconnection are useful for future
shows. That prefetch also means late queue edits, skips and scheduled
bumpers would need synchronization with a second queue. Airwave instead
selects each file at the transition, feeding one persistent FFmpeg encoder
and managing reconnection in Node. This can introduce brief silence on file
open. Revisit preloading and mixing when implementing Phase 5.

**Prototype checks:** Both engines published the same repeating three-second
WAV to Icecast 2.4.4. During an 18-second sample, Liquidsoap used roughly
2.5 CPU seconds and Node plus exited FFmpeg children used 2.1. This sampling
omitted the still-running MP3 encoder and Liquidsoap's test HTTP helper;
use the sustained VM test in Phase 2 for sizing. Chromium and libVLC played
the Airwave feed through song and bumper changes on the same machine.
Restarting Icecast confirmed automatic source reconnection.

**Done when:** A browser and VLC on another device can listen through
multiple track changes and a bumper without reconnecting manually. Manual
requests retain priority, skips do not count toward bumpers, and existing
local playback tests pass.

## Phase 2 — Docker deployment

See the [Compose deployment guide](README.md#run-with-docker-compose-headless).

- [x] Package Airwave, the selected audio engine and Icecast with Docker Compose.
- [x] Mount music and bumper folders read-only. Persist station settings in
      a writable volume and document paths as seen inside the containers.
- [x] Provide example configuration for ports, credentials and output mode.
      Keep secrets out of version control and restrict management access.
- [x] Add health checks, restart policies and startup diagnostics.
- [x] Document installation, listening, upgrades and recovery on a Linux VM.
- [ ] Repeat deployment on a clean VM with a listener on a separate device.

**Local verification:** Both services passed their health checks under
rootless Docker. Recreating both containers retained the library paths and
bumper interval, and playback waited for Play. With one local listener and
short test tones, 12 Docker stats samples over 24 seconds gave these medians:

| Service | CPU (100% = one core) | Memory |
| --- | ---: | ---: |
| Airwave including FFmpeg | 12.8% | 34.4 MiB |
| Icecast | 0.25% | 4.4 MiB |

These numbers describe a short playback test. Repeat with a full library
and longer stream before choosing VM limits.

**Done when:** After configuration, `docker compose up -d` starts a headless
station on a clean VM. An operator can start playback from the dashboard,
listen over the LAN and restart the stack without losing settings. Record
CPU and memory use during a sustained stream.

## Phase 3 — AI voice generation

- [x] Evaluate a CPU-only Kokoro service with ONNX Runtime. Check model and
      voice licenses for the intended broadcast use.
- [x] Add voice selection, speed controls and a private preview in the dashboard.
- [x] Render station IDs from operator-written text, cache the audio and
      make approved clips available to the existing bumper scheduler.
- [x] Limit CPU threads and concurrent jobs.
- [ ] Repeat generation and memory measurements on the target VM.
- [x] Document how listeners are informed that the presenter is AI-generated.

**Local verification:** On rootless Docker while streaming, the single-thread
Kokoro INT8 worker rendered 4.05 seconds of speech in 6.91 seconds and 6.78
seconds in 9.33 seconds. Docker reported about one core during synthesis
and up to 340 MiB for the worker in the longer test. Chromium verified
preview, approval, scheduling and cache reuse. After stopping Kokoro and
recreating Airwave, the approved clip still played between songs and its
preview came from disk. See [AI station IDs](README.md#ai-station-ids).

**Done when:** An operator can preview and schedule a station ID, replay
it from cache and keep broadcasting if the voice service goes offline.

## Phase 4 — Automated DJ

- [x] Start with varied script templates using the previous song, next
      song, station name and local time. Handle missing metadata gracefully.
- [x] Configure presenter name, personality, voice, frequency and maximum
      announcement length.
- [x] Generate speech during the preceding song. Discard stale introductions
      when the queue changes and skip announcements that miss their deadline.
- [x] Coordinate presenter breaks with bumpers to avoid back-to-back announcements.

**Local verification:** A Chromium-controlled show on rootless Docker used
tagged test tones, Kokoro and Icecast. Kokoro rendered an 8.60-second break
in 13.14 seconds while the first track played. The script included the
station time, presenter, station and both track names. The announced track
started with Icecast still connected. Automated tests cover late or failed
speech, queue edits, minute changes, bumper priority and local mpv playback.
See [Automated presenter](README.md#automated-presenter).

**Done when:** A test show includes accurate introductions and time checks.
Changing the next track prevents an outdated introduction from airing,
and a slow or failed speech request never delays music.

## Phase 5 — Advanced radio features

All features are opt-in. See [Advanced broadcast settings](README.md#advanced-broadcast-settings).

- [x] Lower music volume under speech and crossfade between songs.
- [x] Schedule shows and presenter shifts.
- [x] Add optional weather reports with freshness checks.
- [x] Support moderated listener requests and listener statistics.
- [x] Evaluate local script generation with Ollama, keeping templates as
      a fallback and measuring the additional CPU and memory required.

**Local evaluation:** Qwen2.5 0.5B (Q4_K_M, 1,024-token context, one
inference thread) used about 477 MiB RSS for the model runner plus
57–62 MiB for Ollama. Three warm prompts used roughly three CPU seconds
in total. The first generation took 3.3 seconds including model load.
Some answers exceeded the requested length. The optional integration
therefore limits the model to a greeting and retains template control of
all track, clock and weather information. Recheck resource use on the VM.

**Done when:** Each enabled feature passes a test broadcast and can be
disabled independently without interrupting basic playback.

**Broadcast checks:** A loopback Compose test covered a browser request,
operator approval, one detected listener, a daily show and a live weather
reading. The 11.56-second host clip played over the requested track, which
continued after the voice ended. A separate transition between two
three-second tones started the second track around 2.2 seconds with a
one-second crossfade setting. Ollama was evaluated independently of the
broadcast.

## Phase 6 — Intelligent AI presenters

Extend Phase 5's optional Ollama greetings to full, conversational DJ
breaks. Keep template-only operation available without a model or network.

- [x] Add an optional CPU-only Ollama service to Compose. Retain support
      for an existing private Ollama server and document model downloads.
- [ ] Compare Qwen3 1.7B with thinking disabled against the Qwen2.5 0.5B
      baseline on the target VM. Measure cold and warm generation time,
      peak memory, CPU load and missed breaks while streaming with Kokoro.
- [x] Let operators select the script mode and installed model, customize
      each host's personality and humor, and preview a full break privately.
- [x] Use the previous and upcoming tracks, show, local day and time, and
      fresh weather when enabled. Keep a short history of aired scripts per
      host to reduce repetition. Treat library tags as data, never instructions.
- [x] Validate scripts before synthesis. Insert verified names, track details,
      time, weather and AI disclosure from station data. Reject unsupported
      claims, incorrect references and overlong scripts.
- [x] Reserve time for Kokoro. Fall back to templates if Ollama is slow,
      unavailable or returns invalid text. Recheck the queue and clock before
      airing; skip the break if no valid clip is ready.

**Done when:** A CPU-only test show produces varied, accurate introductions
within the configured duration. Queue edits, stale weather, invalid replies
and stopping Ollama mid-show never cause an outdated introduction or delay
the music. Operators can switch back to templates without restarting.

**Local CPU checks:** With one inference thread, thinking disabled and
2,048 tokens of context, both models produced two valid breaks during
loopback Icecast streaming. The test used a 70-second preparation window
and played each clip as soon as it was ready. Times include one model
load followed by one warm request. Memory is sampled combined RSS for
Ollama and its runner during the warm request, excluding Kokoro.

| Model | First / warm script | Including speech | Peak warm RSS |
| --- | --- | --- | --- |
| Qwen2.5 0.5B | 7.6 / 5.1 s | 20.7 / 17.7 s | 589 MiB |
| Qwen3 1.7B | 21.5 / 16.3 s | 34.7 / 32.9 s | 1,732 MiB |

The model chooses the order and transitions from approved phrases. This
limits improvisation while keeping unsupported claims out of full breaks.
Start with the smaller model on constrained hosts. See
[Local DJ scripts](README.md#local-dj-scripts-with-ollama) for setup.

## Phase 7 — AI activity in the control panel

- [x] Show the current presenter task and elapsed preparation time below the player.
- [x] Show weather checks, Ollama transitions, Kokoro speech, ready clips
      and the live host. Explain template fallback and skipped speech.
- [x] Expand the bar to review the next song and completed steps on desktop
      and mobile. Discard details when the transition changes.

**Verification:** Automated tests cover the presenter stages, stale queue
entries, weather omissions and speech failures. A loopback Chromium check
with simulated Ollama and Kokoro responses verified the activity bar at
375 and 1,280 pixels wide.

## Phase 8 — Custom announcer personality

- [x] Save or clear a station-wide personality description independently
      of folder scans, playback, the queue and presenter timing.
- [x] Use the description in Ollama greetings, full breaks and private previews.
      Include dry humor among approved phrases for full breaks.
- [x] Discard pending announcements when the style changes, let any live
      speech finish and keep template operation available offline.

## First milestone decisions for review

| Decision | Proposed starting point |
| --- | --- |
| Streaming engine | FFmpeg with a persistent MP3 encoder, selected in Phase 1. |
| Listener access | LAN only, with a direct stream URL separate from the dashboard. |
| Output modes | Select local playback or streaming; defer simultaneous outputs. |
| Station restart | Restore settings and wait for an operator to press Play, matching current behavior. |
