# Airwave roadmap

**Status:** Phases 1–9 are implemented. Target VM and second-device LAN
checks are still open. [Phases 9–22](#planned-development) cover 54 approved
ideas. Next up: intelligent music programming.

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

## Planned development

The numbers in parentheses are the original idea numbers. All 54 ideas
are approved for planning. Unchecked items still need implementation and
verification. Each phase has a test that defines when it is done.

### Branch and pull request workflow

1. When a phase starts, create `phase-<number>-<short-description>` from
   the latest `main`. For example, use `phase-9-reliability` for Phase 9.
2. Keep the phase's implementation, tests, documentation and checklist
   updates on that branch. Leave unrelated changes out of the PR.
3. At the end of the phase, run `npm test`, check the phase's **Done when**
   criteria and record any outstanding verification.
4. Push the branch. The separate `airwave-pr` agent reviews the diff and
   verification evidence, reports blockers and opens one GitHub PR into
   `main` with the phase number, changes, test results and deployment notes.
5. Share the PR link and wait for the user's approval before merging.

Keep features independently switchable. Test each phase on CPU-only Docker
with Icecast and check that local mpv playback still works. Measure resource
use under load for analysis, speech and model inference. If an optional
service falls behind or goes offline, keep the music playing.

| Phase | Focus | Idea numbers |
| --- | --- | --- |
| 9 | Reliability and 24/7 operation | 22, 23, 41, 42 |
| 10 | Intelligent music programming | 9, 10, 12, 13, 15 |
| 11 | AI presenter evolution | 1, 2, 5, 7, 8 |
| 12 | AI studio and monitoring | 34, 35, 38, 40 |
| 13 | Professional broadcast scheduling | 11, 17, 18, 36 |
| 14 | Public listener website | 25, 30, 32, 37 |
| 15 | Listener interaction | 26, 27, 28, 49 |
| 16 | Live broadcasting | 19, 20, 24 |
| 17 | News and local information | 4, 6, 53 |
| 18 | AI co-hosts and entertainment | 3, 47, 48, 50, 54 |
| 19 | Music library and programming insights | 14, 16, 51, 52 |
| 20 | Studio controls and station operations | 21, 33, 39 |
| 21 | Community and remote access | 29, 31, 44, 45, 46 |
| 22 | Multiple stations | 43 |

## Phase 9 — Reliability and 24/7 operation

- [x] **24/7 unattended operation (41).** Make automatic startup optional.
      Restore the queue and playback position after restarts and preserve
      an intentional pause or stop.
- [x] **Emergency fallback (22).** Maintain a locally available backup
      playlist for library failures and return to normal programming when
      the primary source recovers.
- [x] **Dead air detection (23).** Detect sustained unexpected silence,
      distinguish it from pauses and quiet passages, and alert the operator
      or attempt recovery with a retry limit.
- [x] **Configuration backups (42).** Schedule backups of station settings,
      playlists, schedules and presenter profiles. Document retention and
      provide a tested restore procedure.

**Done when:** An unattended test survives a container restart, a missing
library and unexpected silence. An intentional stop stays stopped, and a
backup restores successfully into a fresh station volume.

**Verification:** A loopback Docker Compose test using Chromium, FFmpeg and
Icecast skipped a silent track, restored playback near 22 seconds with the
queue intact, and respected Pause and Stop across restarts. Removing the
music files triggered the built-in playlist; returning them restored the
primary program. A scheduled backup restored into a fresh Docker volume
and resumed streaming. Local mpv tests also covered a missing library and
restart recovery. Silence detection applies to the Icecast source only.
See [Unattended operation](README.md#unattended-operation) for configuration.

## Phase 10 — Intelligent music programming

- [ ] **Intelligent Auto DJ (9).** Analyze and cache BPM, genre, energy
      and musical key. Use them to choose compatible transitions while
      respecting manually queued songs.
- [ ] **Music rotation rules (10).** Set repeat limits for songs, artists
      and albums. Explain which rule was relaxed if a small library runs
      out of eligible tracks.
- [ ] **Song intro detection (12).** Estimate the first vocal entrance
      and finish presenter speech before it. Allow manual cue corrections
      and use a separate break when confidence is low.
- [ ] **Automatic loudness normalization (13).** Measure loudness in LUFS
      and apply playback gain with peak protection to music, speech and
      bumpers. Preserve the source files.
- [ ] **Smart playlists (15).** Build reusable rules for genre, decade,
      rating and last-played date, with a preview of matching tracks.

**Done when:** A mixed-library show demonstrates rotation rules, consistent
levels and timed introductions. Missing analysis and a very small library
both leave the queue playable.

## Phase 11 — AI presenter evolution

- [ ] **Presenter memory (1).** Remember past shows, conversations and
      recent jokes across restarts. Let operators inspect and clear memory.
- [ ] **Multiple AI hosts (2).** Create reusable profiles with names,
      voices, personalities, backstories and scheduled shifts.
- [ ] **Dynamic moods (5).** Adapt energy to local time, weather and the
      music, within limits set for each presenter.
- [ ] **Advanced improvisation (7).** Allow more original commentary with
      configurable editorial rules, verified facts, duration limits and
      the existing template fallback.
- [ ] **Running jokes (8).** Give hosts recurring catchphrases, inside
      jokes and fictional rivalries with limits on repetition.

**Done when:** Two hosts alternate shifts across a restart, retain distinct
memories and honor their style settings. A rejected script falls back in
time for the next song.

## Phase 12 — AI studio and monitoring

- [ ] **AI control center (34).** Show prompts, scripts, generation times,
      CPU use and AI service health to authorized operators.
- [ ] **Script approval and editing (35).** Review, edit, regenerate,
      approve or reject an upcoming break. Show the deadline and define
      what airs when approval is missing.
- [ ] **Playback history (38).** Search and export the actual broadcast
      timeline, including tracks, bumpers and aired AI transcripts.
- [ ] **System health dashboard (40).** Monitor CPU, RAM, disk space,
      Icecast, Ollama, Kokoro and container health in one place.

**Done when:** An operator can diagnose a slow service, edit a pending
introduction and confirm the aired version in history. Rejected drafts
and private previews stay out of the broadcast log.

## Phase 13 — Professional broadcast scheduling

- [ ] **Themed programming (11).** Schedule recurring blocks such as a
      90s hour, Friday party mix or Sunday chill session.
- [ ] **Broadcast clock (17).** Visualize the hour with music, presenter
      breaks, station IDs, news and weather slots. Show timing conflicts.
- [ ] **Top-of-the-hour IDs (18).** Announce the station and local time
      with a configurable policy for songs that cross the hour.
- [ ] **Drag-and-drop scheduling (36).** Arrange shows, hosts and playlist
      blocks on a calendar with recurrence and overlap checks.

**Done when:** A scheduled show crosses an hour and a day boundary in the
station time zone, follows the selected ID policy and returns to regular
programming without losing queued requests.

## Phase 14 — Public listener website

- [ ] **Listener website (25).** Offer a separate player with artwork,
      current track, presenter information and recently played songs.
- [ ] **Installable mobile app (30).** Make the site a progressive web app
      with background audio and lock-screen controls where supported.
- [ ] **Listener analytics (32).** Chart historical connections, peak
      hours, popular songs and show performance. Explain counting limits
      and provide privacy and retention settings.
- [ ] **Station branding (37).** Customize the station name, logo, colors
      and listener site from the dashboard.

**Done when:** A second device can play the branded stream and see track
updates without operator credentials. Verify mobile controls on supported
devices and compare listener charts with Icecast samples.

## Phase 15 — Listener interaction

- [ ] **Song voting (26).** Let listeners like or dislike songs and vote
      on upcoming tracks, with duplicate and abuse controls.
- [ ] **Song dedications (27).** Attach a moderated message to a request
      and let the presenter read it with the approved song.
- [ ] **Listener shout-outs (28).** Review birthdays, greetings and
      community messages before scheduling them for speech.
- [ ] **Battle of the songs (49).** Offer a timed choice between two
      tracks, for example a 60-second vote. Resolve ties and have the host
      announce the winner.

**Done when:** A test vote selects the right song, a tie resolves predictably
and only approved listener text can reach the speech service or the air.

## Phase 16 — Live broadcasting

- [ ] **Live microphone takeover (19).** Let an operator go live from
      a browser microphone with level checks, music ducking and a clear
      on-air indicator. Restore automation if the connection drops.
- [ ] **Soundboard (20).** Trigger station-owned effects, applause,
      jingles and prerecorded clips with individual volume and stop controls.
- [ ] **Show recording (24).** Record the broadcast mix with timestamps,
      a track listing, storage limits and configurable retention.

**Done when:** An operator can take over, trigger a clip and hand back to
Auto DJ. A microphone disconnect recovers automatically, and the recording
matches the broadcast timeline.

## Phase 17 — News and local information

- [ ] **Song trivia (4).** Introduce artists, albums and recording history
      using verified references. Skip facts without reliable support.
- [ ] **AI news bulletins (6).** Summarize operator-selected RSS feeds
      into scheduled, attributed bulletins with freshness and review rules.
- [ ] **Local community radio (53).** Include local events, community
      announcements, sunrise and sunset times, regional information and
      weather alerts from trusted sources.

**Done when:** An operator can trace each factual item to its source.
Stale alerts, unavailable feeds and unsupported claims are omitted without
delaying the next track.

## Phase 18 — AI co-hosts and entertainment

- [ ] **AI co-hosts (3).** Produce short, timed conversations and playful
      banter between two distinct presenters.
- [ ] **AI radio dramas (47).** Schedule serialized fictional stories
      with multiple voices, original effects and episode continuity.
- [ ] **Self-aware AI humor (48).** Give hosts an optional comedic take
      on being AI, such as joking about a RAM upgrade and a promotion.
- [ ] **Virtual station universe (50).** Maintain shared fictional
      characters, imaginary management and storylines across shows.
- [ ] **Evolving personalities (54).** Let presenters develop preferences,
      interests and conversational habits. Give operators control over
      what is retained, changed or reset.

**Done when:** Two hosts carry an approved storyline across episodes while
keeping fiction separate from factual bulletins. Operators can reset a
character, and late dialogue never stalls playback.

## Phase 19 — Music library and programming insights

- [ ] **Music library management (14).** Edit metadata, find duplicates,
      identify missing artwork and scan automatically for new songs. Store
      edits separately by default to preserve the read-only music mount.
- [ ] **Listener-driven rotation (16).** Use requests and ratings to
      influence Auto DJ within repeat limits and operator priorities.
- [ ] **AI producer (51).** Review the day's programming, flag repetitive
      announcements and suggest scheduling changes for operator approval.
- [ ] **Time machine radio (52).** Build a show around a selected year
      using library tracks, period presentation, verified historical
      events and trivia.

**Done when:** A new song appears automatically, a metadata correction
survives a rescan and a year-based show uses eligible songs. Operators can
review recommendations and explain how listener feedback affected rotation.

## Phase 20 — Studio controls and station operations

- [ ] **Commercial scheduling (21).** Schedule advertisements, sponsorships
      and station promotions with frequency limits and proof-of-play logs.
- [ ] **Professional studio layout (33).** Offer a dual-deck view with
      waveforms, VU meters and a preview of the next transition.
- [ ] **Multiple operator accounts (39).** Add administrator, DJ and
      moderator roles. Enforce permissions on the server and log changes.

**Done when:** A DJ can run a scheduled break from the studio view, a
moderator can review requests without changing station settings and an
administrator can verify access and playback records.

## Phase 21 — Community and remote access

- [ ] **Live chat (29).** Add moderated chat alongside the listener player
      with reporting, rate limits and moderation tools.
- [ ] **Discord integration (31).** Post now-playing updates, accept song
      requests and restrict station commands to authorized roles.
- [ ] **Home Assistant integration (44).** Expose station controls and
      status, and route selected announcements to household speakers.
- [ ] **Notifications (45).** Send actionable Discord, email or push
      alerts for outages, low disk space and recovery. Group repeated alerts.
- [ ] **Remote broadcasting (46).** Document HTTPS reverse proxy setup
      and secure remote operator access. Keep internal AI services and
      Icecast source credentials private.

**Done when:** Test a remote session over HTTPS, role restrictions, chat
moderation and a failure-and-recovery alert. Disconnect each integration
and verify that local controls and broadcasting still work.

## Phase 22 — Multiple stations

- [ ] **Multiple radio stations (43).** Run several independent stations
      from one installation. Separate queues, schedules, hosts, branding,
      streams, settings and operator access. Set resource limits for shared
      CPU and speech services.

**Done when:** Two stations broadcast simultaneously to different Icecast
mounts. Restarting one leaves the other on air. Verify access isolation and
measure CPU, memory and missed announcements under concurrent load.

## First milestone decisions for review

| Decision | Proposed starting point |
| --- | --- |
| Streaming engine | FFmpeg with a persistent MP3 encoder, selected in Phase 1. |
| Listener access | LAN only, with a direct stream URL separate from the dashboard. |
| Output modes | Select local playback or streaming; defer simultaneous outputs. |
| Station restart | Wait for Play by default; Phase 9 adds optional resume after restart. |
