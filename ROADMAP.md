# Airwave roadmap

**Status:** Phase 1 implemented and tested on one host. A second-device
LAN check is still open. Phases 2–5 are planned.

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

Develop the Compose setup alongside the streaming prototype so the first
milestone is tested in its intended environment.

- [ ] Package Airwave, the selected audio engine and Icecast with Docker Compose.
- [ ] Mount music and bumper folders read-only. Persist station settings in
      a writable volume and document paths as seen inside the containers.
- [ ] Provide example configuration for ports, credentials and output mode.
      Keep secrets out of version control and restrict management access.
- [ ] Add health checks, restart policies and startup diagnostics.
- [ ] Document installation, listening, upgrades and recovery on a Linux VM.

**Done when:** After configuration, `docker compose up -d` starts a headless
station on a clean VM. An operator can start playback from the dashboard,
listen over the LAN and restart the stack without losing settings. Record
CPU and memory use during a sustained stream.

## Phase 3 — AI voice generation

- [ ] Evaluate a CPU-only Kokoro service with ONNX Runtime. Check model and
      voice licenses for the intended broadcast use.
- [ ] Add voice selection, speed controls and a private preview in the dashboard.
- [ ] Render station IDs from operator-written text, cache the audio and
      make approved clips available to the existing bumper scheduler.
- [ ] Limit CPU threads and concurrent jobs. Measure generation time and
      memory use while streaming on the target VM.
- [ ] Document how listeners are informed that the presenter is AI-generated.

**Done when:** An operator can preview and schedule a station ID, replay
it from cache and keep broadcasting if the voice service goes offline.

## Phase 4 — Automated DJ

- [ ] Start with varied script templates using the previous song, next
      song, station name and local time. Handle missing metadata gracefully.
- [ ] Configure presenter name, personality, voice, frequency and maximum
      announcement length.
- [ ] Generate speech during the preceding song. Discard stale introductions
      when the queue changes and skip announcements that miss their deadline.
- [ ] Coordinate presenter breaks with bumpers to avoid back-to-back announcements.

**Done when:** A test show includes accurate introductions and time checks.
Changing the next track prevents an outdated introduction from airing,
and a slow or failed speech request never delays music.

## Phase 5 — Advanced radio features

Prioritize these independently after the automated presenter is reliable.

- [ ] Lower music volume under speech and crossfade between songs.
- [ ] Schedule shows and presenter shifts.
- [ ] Add optional weather reports with freshness checks.
- [ ] Support moderated listener requests and listener statistics.
- [ ] Evaluate local script generation with Ollama, keeping templates as
      a fallback and measuring the additional CPU and memory required.

**Done when:** Each enabled feature passes a test broadcast and can be
disabled independently without interrupting basic playback.

## First milestone decisions for review

| Decision | Proposed starting point |
| --- | --- |
| Streaming engine | FFmpeg with a persistent MP3 encoder, selected in Phase 1. |
| Listener access | LAN only, with a direct stream URL separate from the dashboard. |
| Output modes | Select local playback or streaming; defer simultaneous outputs. |
| Station restart | Restore settings and wait for an operator to press Play, matching current behavior. |
