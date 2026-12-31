# Airwave

Airwave plays a local music collection through the station computer’s default audio device or broadcasts to Icecast. Browsers on the trusted network can control the shared player. Icecast listeners only need the stream URL.

## Run with Docker Compose (headless)

Install [Docker Engine and the Compose plugin](https://docs.docker.com/engine/install/) on a Linux VM. From the repository root, create a private configuration file and generate passwords:

```bash
test -e .env || install -m 600 .env.example .env
openssl rand -hex 24
openssl rand -hex 24
```

Edit `.env`. Use one generated value for `ICECAST_PASSWORD` and the other for `AIRWAVE_PASSWORD`. Use only letters, digits, `_` and `-` for the source password. Compose refuses to start with empty credentials. Keep this file private: anyone with Docker access can inspect container settings. The stack creates random Icecast relay and admin credentials on each start.

- Set `MUSIC_PATH` and `BUMPER_PATH` to separate **host** directories. The defaults are `./music` and `./bumpers`. Docker may create empty directories for missing paths. The Airwave container runs as UID 1000; grant it read access to files and traversal access to directories. With rootless Docker, check the mapped host UID.
- For LAN listening, set **both** `LISTEN_BIND` and `LISTEN_HOST` to the VM's LAN IPv4 address, e.g. `192.168.1.20`. Allow TCP `LISTEN_PORT` (default `8000`) only from the trusted LAN. The listener endpoint has no password. By default both services publish only on loopback.
- Leave `DASHBOARD_BIND=127.0.0.1` to manage the VM through SSH. If you publish the dashboard directly on a trusted LAN, restrict TCP `DASHBOARD_PORT` (default `3000`) to operators. HTTP Basic credentials travel unencrypted. Check Docker's port forwarding rules as well as the host firewall.

```bash
docker compose config -q
docker compose up -d
docker compose ps
```

The first launch builds Airwave, Icecast and Kokoro. The Kokoro build downloads and verifies the quantized model and voice files. No GPU, API key or host sound device is needed. To run without building the voice worker, start only `docker compose up -d airwave` (this also starts Icecast). For local speakers use the native installation below.

From your workstation, run `ssh -N -L 3000:127.0.0.1:3000 user@vm` with your VM login. Open **http://localhost:3000**, sign in as `radio` with `AIRWAVE_PASSWORD`, then:

1. Use the demo library or open station settings and scan **`/music`**. For optional announcements, choose **Bumpers → Set folder → `/bumpers`**. These container paths are mounted read-only.
2. Press **Play** to broadcast and listen in this browser. If the station is already playing, click **Listen** or adjust the volume. You can also open `http://192.168.1.20:8000/airwave.mp3` in VLC using your configured address and port. With loopback-only listening, also forward port 8000 over SSH with `-L 8000:127.0.0.1:8000`.
3. Run `docker compose stats --no-stream` during playback to check resource usage.

### Maintenance and recovery

- `docker compose logs --tail=80 airwave icecast kokoro` shows startup and connection errors. Health checks verify the Icecast status endpoint, authenticated dashboard and voice worker. A healthy station can be idle. Exited services restart automatically unless explicitly stopped; an unhealthy status alone does not restart them.
- After editing `.env`, run `docker compose up -d`. For upgrades, back up `.env` and the settings file (`docker compose cp airwave:/data/station.json ./station-backup.json` after saving settings), update the checkout, then run `docker compose build --pull` and `docker compose up -d`.
- The named `station` volume preserves settings across restarts and `docker compose down`. Keep the same Compose project name. **`docker compose down -v` deletes the settings volume, including scheduled backups.** Stop Airwave before restoring settings so a shutdown checkpoint cannot overwrite them.
- Playback waits for **Play** after a restart unless you enable [unattended operation](#unattended-operation). If a folder fails to load, check `docker compose exec airwave ls -la /music /bumpers`, correct the mounts or permissions, and rescan.
- If you use AI station IDs, also back up the WAV files with `docker compose exec -T airwave tar -C /data -cf - .airwave-voice > voice-backup.tar`. To restore, run `docker compose exec -T airwave tar -C /data -xf - < voice-backup.tar` before restoring the matching settings and restarting Airwave. Keep backups private; they can contain unapproved previews.

### Unattended operation

Open **Broadcast settings → Unattended operation**. All recovery features
are optional and default to off. Save the settings and press **Play** for
the first broadcast.

- **Restore queue and resume** saves the current item, position, ordered
  queue, history and bumper count when playback changes, every five seconds
  while playing and on clean shutdown. Only a station that was playing
  resumes automatically. **Pause** retains the position. **Stop** resets
  it to zero. Both keep the station off air across restarts. After a crash,
  a few seconds may repeat. Tracks are matched by path, approved IDs by
  their cache key. Missing entries are skipped. An interrupted presenter
  break resumes with the reserved song; old speech is discarded.
- **Emergency playlist** uses Airwave's built-in ambient demo tracks if
  a music file fails during playback or a resumed station cannot open its
  library. The presenter waits while emergency audio plays. Airwave checks
  the primary library every 15 seconds and switches back when it can.
  Pausing or stopping suspends recovery. An empty manual queue is intentional.
- **Icecast → Silence warning** checks outgoing PCM during active playback.
  Choose 5–300 seconds (try 30) or 0 to disable. Audio above approximately
  −72 dBFS resets the timer. Long intentional silences can still trigger it.
  The dashboard and logs report silence. Optional automatic skipping allows
  two attempts in five minutes. With no next song and no fallback, the
  station only warns. This measures the source, not a listener's connection.

### Scheduled backups and restore

Set **Back up settings every** to 1–168 hours. Airwave creates the first
backup when due, checks once a minute while running and keeps seven
completed sets in `/data/.airwave-backups/` (native: `.airwave-backups`
beside the config). Each `station-<timestamp>` directory contains
`station.json` and `.airwave-voice/` with approved IDs. This includes
presenter profiles, show schedules and the playback queue. Resume still
requires the saved resume setting. Back up music, bumper folders, `.env`
and model files separately. Keep exported copies private and off the VM.

Export a completed set, substituting its directory name below:

```sh
docker compose exec airwave ls -1 /data/.airwave-backups
mkdir -m 700 station-restore
backup=station-1798738870453  # replace with the name from the listing
docker compose cp "airwave:/data/.airwave-backups/$backup/." ./station-restore/
```

Restore into a fresh `station` volume or a stopped installation with the
same media mounts. Keep a separate copy of the old settings before replacing
them. **Starting the service can immediately broadcast** if the snapshot
was taken on air with resume enabled.

```sh
docker compose stop airwave
tar -C station-restore -cf - station.json .airwave-voice | \
  docker compose run --rm --no-deps -T airwave sh -c 'umask 077; tar -C /data -xf -'
docker compose up -d
```

For native playback stop the process, copy `station.json` to the configured
settings path and `.airwave-voice` alongside it, then restart Airwave.

## Run without Docker

Use Linux with Node.js 22 or newer and npm. For local playback (default), install `mpv` on your PATH and launch from a desktop account with access to your audio device. For headless playback, see [Icecast streaming](#icecast-streaming).

```sh
npm ci
npm start
```

Open **http://localhost:3000** on the station computer, or use the LAN address printed at startup on another computer. If a firewall blocks access, allow TCP port 3000 only from your trusted network. Stop the server with Ctrl+C.

**Network access:** By default Airwave listens on all IPv4 interfaces without a password. Anyone who can reach it can control playback and scan audio folders readable by the station account. Use a trusted LAN only. Set `AIRWAVE_PASSWORD` to require the username `radio` and your chosen password. HTTP Basic authentication does not encrypt traffic. Do not expose the server to the internet.

```sh
# Example: password-protected LAN access, custom port and starting folder
AIRWAVE_PASSWORD='replace-me' PORT=3030 npm start -- "/path/to/Music"

# Restrict access to the station computer
HOST=127.0.0.1 npm start
```

## Icecast streaming

1. Install FFmpeg with `libmp3lame` on the station. Run an Icecast 2.4 server (tested with 2.4.4) on the trusted LAN. Set unique source, relay and admin passwords in `icecast.xml`, then restart Icecast. Allow listeners to reach the Icecast port (usually TCP 8000). Keep the dashboard port restricted to operators.
2. After `npm ci`, start Airwave with the following Bash example. Replace the LAN address with the address of your Icecast server. Use the Icecast **source** password at the prompt.

```bash
read -rsp 'Icecast source password: ' ICECAST_PASSWORD
export ICECAST_PASSWORD
HOST=127.0.0.1 ICECAST_URL=http://127.0.0.1:8000/airwave.mp3 \
  ICECAST_LISTEN_URL=http://192.168.1.20:8000/airwave.mp3 npm start
```

3. Open the dashboard on the station at `http://localhost:3000` (or forward that port over SSH). Press **Play** to start publishing and listening. If the browser blocks audio, click **Listen**. Share the displayed MP3 URL with listeners. Open it directly in a browser or VLC’s **Open Network Stream**. **Stop listening** only disconnects that browser.

`ICECAST_URL` selects streaming instead of local playback and points to the source mount. `ICECAST_USER` defaults to `source`. `ICECAST_LISTEN_URL` defaults to `ICECAST_URL`; set it separately when listeners need a different hostname. Both URLs must use HTTP with a mount path and no embedded credentials. HTTP sends credentials without encryption; use a private network. Omit `ICECAST_URL` to return to mpv on the next launch.

Airwave publishes 128 kbps stereo MP3 at 44.1 kHz. A single encoder runs from first playback until Airwave exits. Pause and an empty queue send silence, keeping listeners connected. Seek and skip affect everyone; volume and mute affect only the monitoring browser. The dashboard tracks the source, so buffered audio may lag by several seconds. There can be a brief silence while each file opens.

If Icecast disconnects, Airwave holds playback while disconnected and retries every three seconds. Check the dashboard for errors, including a wrong source password or an occupied mount. Listeners may need to reopen the stream after an outage. A failed file decode stops playback; choose another track to resume.

## Run a show

1. First launch opens a demo library with locally synthesized instrumental loops and fictional track metadata. Click **Demo library** or the settings gear and enter the full path to your music folder **on the station computer**. You can also pass a directory at startup as shown above.
2. Airwave searches subfolders for MP3, FLAC, Ogg, Opus, M4A, AAC, WAV, AIFF, WMA, ALAC, APE and WavPack files. It uses embedded tags and artwork when available. Hidden entries, nested symlinks and unreadable files are skipped. Rescan after adding files. A successful scan stops playback and replaces the queue.
3. Click **Play** to start. Click a track title to play it immediately. Use **+** to queue it ahead of random picks. Manual requests play in the order added. Queue a song before starting to open with your first request.
4. **Auto DJ** keeps four upcoming tracks available when possible. Disable it to remove automatic picks and stop after the last manual request. Use **…** to remove a track or move it to the front. Small libraries will repeat.
5. Use the player to pause, resume, skip or seek. In local mode the volume control adjusts mpv for everyone.

The folder selected in settings, volume and Auto DJ preference are saved in `.airwave.json`. Enable **Restore queue and resume** for playback recovery. Device errors are shown in the dashboard.

## Station bumpers

Open **Bumpers → Set folder** and scan a folder of short station IDs or announcements. Use separate folders, for example `~/Music` and `~/Bumpers`, with neither inside the other. Both libraries support the same formats and nested folders.

Enter the number of songs between bumpers and click **Apply**. For example, `3` plays a random bumper after three completed songs, just before the fourth. `0` disables automatic bumpers (the default). **Up next** shows the countdown. This works with manual queues and Auto DJ. Skips don’t count, and no automatic bumper plays at the end of an empty queue.

Click a bumper to play immediately, or use **+** to queue it. A manually played bumper resets the count. Rescanning the bumper folder clears queued bumpers and preserves songs. The folder and interval persist across restarts; the count resets on rescan, schedule change or restart without resume.

## AI station IDs

For an existing Compose deployment, run `docker compose up -d --build`. The CPU-only Kokoro service is internal to Compose. Native Airwave can use an independently hosted copy of `docker/kokoro` by setting `KOKORO_URL` to its private HTTP origin. Do not expose the unauthenticated worker to listeners.

1. Open **Bumpers → AI station IDs**. No bumper folder is required. Write a short English announcement (up to 240 characters and 30 seconds), select an American voice (Michael, Heart or Bella), and set the speed.
2. Click **Generate preview**. Press play on the preview audio to check the wording and pronunciation. It plays only in your browser. Editing the script, speed or voice requires a new preview.
3. Click **Add to Bumpers** to approve the clip. If automatic scheduling is already enabled, the ID becomes eligible immediately. Otherwise set the number of completed songs between bumpers and click **Apply**, or queue it manually with **+**.
4. To preview an approved ID again, select its text in **AI station IDs** and generate the preview. To retire it, click **Remove**. This clears queued bumpers and resets the countdown. Wait until a playing bumper finishes before removing one. Folder rescans preserve approved IDs.

Airwave caches WAVs by script, voice and speed in `.airwave-voice` next to the settings file. Approved audio persists in the station volume. On each new render the cache retains up to 32 unapproved previews, including retired IDs. A cached preview requires no inference. When Kokoro is unavailable only new renders fail; approved IDs keep playing. One render runs at a time using a single ONNX inference thread. Generation can take longer than the clip itself.

**Listener disclosure:** Include a spoken disclosure in the IDs you schedule, for example “You're listening to Airwave. Your host is an AI-generated voice.” Also identify the synthetic presenter wherever you publish the stream URL. The disclosure in the starter script is editable; Airwave does not append it automatically.

**Licensing:** [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) and the [bundled voices](https://github.com/thewh1teagle/kokoro-onnx#license) are listed under Apache 2.0, which allows commercial use. The wrapper is MIT; eSpeak NG and phonemizer use GPLv3. Review redistribution obligations if publishing the image. These licenses do not clear third-party scripts, music or other broadcast rights.

## Automated presenter

With Kokoro configured, open **Up next → AI presenter**. The presenter starts off. Enable automatic announcements, choose a name, station, voice and personality, then set how many completed songs should play between breaks and a maximum length in seconds. For time checks, use **Use browser time zone** or enter the station's IANA zone, e.g. `Europe/London`. The container may default to UTC.

Airwave uses local English templates and Kokoro. Each break identifies the host as AI. Depending on the time budget and available tags it can name the song that just ended, introduce the next one and announce the local time. Check the library metadata before enabling automatic speech: titles (including fallback filenames) and artist tags may be spoken without individual approval. Personality changes wording; voice changes how it sounds.

- The presenter works with manual requests and Auto DJ. Skips and bumpers do not count toward its interval. A manual or scheduled bumper takes priority, deferring the presenter until another song finishes. A bumper after every song leaves no room for the presenter.
- Airwave prepares the clip during the preceding song. The dashboard shows progress and the spoken script during playback. Queue changes invalidate an outdated introduction. Time checks use the expected minute at the end of the song and are rechecked at the transition. Unknown track durations omit the time check.
- If the clip is late, over the limit or unavailable, music continues and Airwave tries again on the next eligible song. Short limits can leave too little time even for the station identification. Start with 15–20 seconds.
- When speech starts the announced song is reserved. Queue edits affect later tracks. **Next** skips the rest of the speech and starts the announced song. Selecting a track directly still overrides playback.
- Settings persist. Saving settings, rescanning music or restarting Airwave resets the song count. Disabling the presenter lets an active break finish. Automatic speech uses a temporary WAV and does not add anything to the bumper library.

### Announcer personality

Open **Station settings → Announcer personality** and describe how the host
should sound in up to 400 characters. For example: “The announcer is a
sarcastic but funny guy.” Click **Save personality**. This keeps playback,
the queue and the song count intact. Clear the text and save to return to
the personality and humor presets.

The description applies to all hosts, including scheduled shows. Airwave
sends it to the configured Ollama server for greetings and full breaks.
In full mode, style words such as *sarcastic*, *playful*, *energetic* or
*calm* narrow the approved phrases available to the model. The description
also guides selection among those phrases. The voice and template-only
announcements stay the same. Use **Broadcast settings → Preview break
privately** to hear the saved style with the next song.

### AI activity

The **AI activity** bar below the player updates about once a second.
Expand it to see the next song and the steps for the current break, including
weather checks, Ollama script generation, template fallback and Kokoro speech.
Quick steps remain in the list even if they finish between dashboard updates.
The timer measures preparation time. Once the clip is ready, the bar also
shows how long the speech will last.

The bar follows the station clock. During a break it shows the host on mic;
listeners may hear the voice later because of stream buffering. Changing
the next song clears the previous transition details. The station keeps
no permanent activity log.

## Music programming

Open **Music programming** below the player. Matching, rotation, vocal
protection and normalization start disabled. Changes affect upcoming playback.
Local installations need FFmpeg with the `ebur128` filter for analysis.

- **Match Auto DJ transitions** favors similar tempo, energy, key and tagged
  genre. The station estimates BPM from rhythmic onsets, energy from transient
  activity and major/minor key from pitch classes in the first minute.
  Genre and year come from file tags. Missing values contribute no match bonus.
  Manual picks and approved requests stay ahead of automatic picks.
- **Rotation** sets a minimum of 0–100 intervening songs for each song,
  artist and album. Zero disables that rule. Automatic picks consider recent
  songs and the queue ahead of the pick. If necessary, the station relaxes
  album separation first, then artist, then song. **Up next** identifies
  violated rules. Unknown artist and album tags are ignored.
- **Protect vocals** works with **Talk over the next song** in Icecast
  broadcast settings. The detector looks for a sustained change in pitched
  vocal-band sound within the first minute. Instruments can resemble voices
  and early vocals can be missed. Check the estimate in **Song details**.
  Set a manual first-vocal cue in seconds, clear it to restore detection,
  or enter zero to force a separate break. Speech must fit with one second
  to spare. Short or uncertain intros use a separate break.
- **Normalize** uses full-file stereo integrated loudness and true peak for
  music, bumpers and prepared speech. The target is −16 LUFS, with a −2 dBTP
  ceiling and at most 12 dB of boost. Dynamic tracks may stay quieter.
  The Icecast speech mix also has an output limiter. Files are never rewritten.
- **Smart playlists** combine exact genre (case insensitive), starting year
  of a decade, minimum rating and an exclusive UTC date. Empty fields match
  anything. Unplayed songs match the date filter. Set ratings in **Song details**
  (0 means unrated). Preview the matches, save under a reusable name or queue
  the current matches in library order. Saving under the same name replaces
  the rule. Ratings, cues and last-started timestamps follow file paths.

Analysis runs one file at a time in the background when matching, normalization
or vocal protection is enabled. Rescan after replacing files. The disposable
cache next to the station settings (`.analysis` suffix) uses path, size and
modification time. It can be rebuilt after a restore. During analysis or on
failure, tracks remain playable at their original level. Generated demo
tracks have no file analysis. Ratings, cues, history and playlists live in
the station settings and are included in scheduled backups.

## Advanced broadcast settings

Open **Broadcast settings** under the player. Each feature starts disabled.
Settings are saved with the station. The mixer applies to Icecast streams;
local mpv still plays items sequentially.

### Mixing

- **Crossfade:** Choose 1–10 seconds, or 0 to turn it off. Airwave buffers
  the end of the outgoing track and starts the next song over it. The
  queue advances at the start of the overlap. Actual overlap can be shorter
  while opening a file. Both songs must be at least twice the configured
  length. Skips, bumpers and scheduled presenter breaks bypass crossfading.
- **Talk over the next song:** Airwave mixes the AI presenter over the
  beginning of the announced song at 16% music gain, then restores the
  music over 0.8 seconds. The player follows the song clock. Next during
  speech ends the voice and continues the song; seeking also ends the
  voice. Short songs without room for the voice and fade play after the
  complete announcement. There is no automatic detection of sung vocals.

### Shows and presenter shifts

Enable **AI presenter**, then add up to 12 non-overlapping daily shows.
Each has a title, start and end, host name and voice. The schedule uses
the presenter time zone and supports overnight shows. For example,
22:00–02:00 includes midnight. The host changes at an eligible break;
outside shows Airwave uses the default host. Shows do not start playback
or replace the music queue. Remove a show and save to disable its override.

### Requests and listener counts

The request page is a separate, unauthenticated HTTP service. In Compose
it defaults to `http://127.0.0.1:3001/`. To share it, set `REQUEST_BIND`
to the LAN address, optionally change `REQUEST_PORT`, and recreate the
service with `docker compose up -d`. For native use set `REQUEST_PORT` and
optionally `REQUEST_HOST` (defaults to `HOST`). Restrict access to the
trusted LAN. Leave the dashboard port private.

Enable requests only if listeners may search the library's titles and
artists, including fallback filenames. Share the request URL with listeners.
Search returns up to 20 songs, excluding bumpers. **Requests → Queue**
adds an approved song as a manual request; **Decline** drops it. The
pending list holds 50 songs, excludes duplicates and permits one submission
per source address every 30 seconds. A proxy or rootless port forwarder
may make several listeners share one address. Disabling requests, restarting
Airwave or rescanning music clears pending requests.

**Listener count** samples the configured mount in Icecast's public
`/status-json.xsl` every 10 seconds. The peak is the highest sample since
enabling statistics or restarting Airwave. These are connections, including
dashboard monitors, rather than unique people.

### Optional presenter extras

Allow 20–30 seconds for longer announcements. Airwave omits extras when
time is short. Music and template announcements can run offline.

- **Weather** sends the configured latitude and longitude to
  [Open-Meteo](https://open-meteo.com/) and uses its current temperature and
  weather code. Data is cached for 10 minutes and must be less than 30
  minutes old through the expected break. Failed or stale readings are
  omitted. The free endpoint is for non-commercial use. Review the
  [terms and attribution requirements](https://open-meteo.com/en/terms)
  before broadcasting and credit Open-Meteo where listeners access the show.

### Local DJ scripts with Ollama

Templates are the default. To run the optional CPU service, set these in `.env`:

```dotenv
COMPOSE_PROFILES=ollama
OLLAMA_URL=http://ollama:11434
OLLAMA_MODEL=qwen3:1.7b
```

```sh
docker compose up -d ollama
docker compose exec ollama ollama pull qwen3:1.7b
docker compose up -d --build
```

Models persist in the `models` volume. The service publishes no host port.
For a smaller model, pull `qwen2.5:0.5b` and choose it on the dashboard.
To use an existing private server, omit `COMPOSE_PROFILES` and set
`OLLAMA_URL` to its reachable HTTP origin. Container `localhost` refers
to Airwave itself. Use a trusted endpoint with `/api/tags` and structured
`/api/generate` support. Airwave never downloads a model automatically.

1. In **AI presenter**, save a voice, personality, humor and a 20–30 second
   limit. Daily shows can override the personality and humor.
2. In **Broadcast settings → Presenter scripts**, choose a mode and installed
   model. **Ollama greeting** adds a short, unreviewed opening to a template.
   **Ollama full break** lets the model arrange the introduction and choose
   approved phrases for the previous track, transition and upcoming track.
   Airwave inserts the actual data and AI disclosure. Only full mode sends
   song descriptions, host details, show, local day/time, optional fresh
   weather and recent phrase choices to Ollama. Check tags before airing.
3. With a current and upcoming song, choose a preview host and click
   **Preview break privately**. This uses the saved AI presenter settings,
   unsaved broadcast options and current clock. Play the result in the
   dialog. Preview shares Kokoro with live breaks; try it before going live.
4. Save the broadcast settings and enable automatic announcements. Select
   **Templates** and save at any time to stop using Ollama.

Full mode excludes the last three aired bridges for each host name and
voice. History resets on restart. Ollama gets at most 45 seconds (six
for greetings), leaving at least 12 seconds for synthesis. Short tracks,
unavailable models, invalid output and scripts over budget use templates.
The presenter skips late, stale or overlong audio without delaying music.

## Test

`npm test` runs queue, playback, presenter and station ID tests with temporary tones, silent mpv output and simulated Icecast and speech services. Tests require `ffmpeg` with `libmp3lame` and `mpv`. No running containers are required.
