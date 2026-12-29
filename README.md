# Airwave

Airwave plays a local music collection through the station computer’s default audio device or broadcasts to Icecast. Browsers on the trusted network can control the shared player. Icecast listeners only need the stream URL.

## Run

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

3. Open the dashboard on the station at `http://localhost:3000` (or forward that port over SSH). Press **Play** to start publishing, then **Listen** to monitor the stream. Share the displayed MP3 URL with listeners. Open it directly in a browser or VLC’s **Open Network Stream**. **Stop listening** only disconnects that browser.

`ICECAST_URL` selects streaming instead of local playback and points to the source mount. `ICECAST_USER` defaults to `source`. `ICECAST_LISTEN_URL` defaults to `ICECAST_URL`; set it separately when listeners need a different hostname. Both URLs must use HTTP with a mount path and no embedded credentials. HTTP sends credentials without encryption; use a private network. Omit `ICECAST_URL` to return to mpv on the next launch.

Airwave publishes 128 kbps stereo MP3 at 44.1 kHz. A single encoder runs from first playback until Airwave exits. Pause and an empty queue send silence, keeping listeners connected. Seek and skip affect everyone; volume and mute affect only the monitoring browser. The dashboard tracks the source, so buffered audio may lag by several seconds. There can be a brief silence while each file opens.

If Icecast disconnects, Airwave holds playback while disconnected and retries every three seconds. Check the dashboard for errors, including a wrong source password or an occupied mount. Listeners may need to reopen the stream after an outage. A failed file decode stops playback; choose another track to resume.

## Run a show

1. First launch opens a demo library with locally synthesized instrumental loops and fictional track metadata. Click **Demo library** or the settings gear and enter the full path to your music folder **on the station computer**. You can also pass a directory at startup as shown above.
2. Airwave searches subfolders for MP3, FLAC, Ogg, Opus, M4A, AAC, WAV, AIFF, WMA, ALAC, APE and WavPack files. It uses embedded tags and artwork when available. Hidden entries, nested symlinks and unreadable files are skipped. Rescan after adding files. A successful scan stops playback and replaces the queue.
3. Click **Play** to start. Click a track title to play it immediately. Use **+** to queue it ahead of random picks. Manual requests play in the order added. Queue a song before starting to open with your first request.
4. **Auto DJ** keeps four upcoming tracks available when possible. Disable it to remove automatic picks and stop after the last manual request. Use **…** to remove a track or move it to the front. Small libraries will repeat.
5. Use the player to pause, resume, skip or seek. In local mode the volume control adjusts mpv for everyone.

The folder selected in settings, volume and Auto DJ preference are saved in `.airwave.json`. The queue and playback position last only for the current session. Playback starts only on request. A device or playback failure stops the player and displays an error.

## Station bumpers

Open **Bumpers → Set folder** and scan a folder of short station IDs or announcements. Use separate folders, for example `~/Music` and `~/Bumpers`, with neither inside the other. Both libraries support the same formats and nested folders.

Enter the number of songs between bumpers and click **Apply**. For example, `3` plays a random bumper after three completed songs, just before the fourth. `0` disables automatic bumpers (the default). **Up next** shows the countdown. This works with manual queues and Auto DJ. Skips don’t count, and no automatic bumper plays at the end of an empty queue.

Click a bumper to play immediately, or use **+** to queue it. A manually played bumper resets the count. Rescanning the bumper folder clears queued bumpers and preserves songs. The folder and interval persist across restarts; the count resets on restart, rescan or schedule change.

## Test

`npm test` runs queue and playback tests with temporary test tones, silent mpv output and a simulated Icecast source socket. Tests require `ffmpeg` with `libmp3lame` and `mpv`. No running Icecast server is required.
