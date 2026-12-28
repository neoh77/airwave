# Airwave

Airwave plays a local music collection through the station computer’s default audio device. Any browser on the same trusted network can control the shared player. Audio stays on the station computer.

## Run

Use Linux with Node.js 22 or newer, npm, and `mpv` on your PATH. Launch from the desktop account with access to your audio device.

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

## Run a show

1. First launch opens a demo library with locally synthesized instrumental loops and fictional track metadata. Click **Demo library** or the settings gear and enter the full path to your music folder **on the station computer**. You can also pass a directory at startup as shown above.
2. Airwave searches subfolders for MP3, FLAC, Ogg, Opus, M4A, AAC, WAV, AIFF, WMA, ALAC, APE and WavPack files. It uses embedded tags and artwork when available. Hidden entries, nested symlinks and unreadable files are skipped. Rescan after adding files. A successful scan stops playback and replaces the queue.
3. Click **Play** to start. Click a track title to play it immediately. Use **+** to queue it ahead of random picks. Manual requests play in the order added. Queue a song before starting to open with your first request.
4. **Auto DJ** keeps four upcoming tracks available when possible. Disable it to remove automatic picks and stop after the last manual request. Use **…** to remove a track or move it to the front. Small libraries will repeat.
5. Use the player to pause, resume, skip, seek or adjust mpv’s volume. All connected dashboards share the same controls.

The folder selected in settings, volume and Auto DJ preference are saved in `.airwave.json`. The queue and playback position last only for the current session. Playback starts only on request. A device or playback failure stops the player and displays an error.

## Station bumpers

Open **Bumpers → Set folder** and scan a folder of short station IDs or announcements. Use separate folders, for example `~/Music` and `~/Bumpers`, with neither inside the other. Both libraries support the same formats and nested folders.

Enter the number of songs between bumpers and click **Apply**. For example, `3` plays a random bumper after three completed songs, just before the fourth. `0` disables automatic bumpers (the default). **Up next** shows the countdown. This works with manual queues and Auto DJ. Skips don’t count, and no automatic bumper plays at the end of an empty queue.

Click a bumper to play immediately, or use **+** to queue it. A manually played bumper resets the count. Rescanning the bumper folder clears queued bumpers and preserves songs. The folder and interval persist across restarts; the count resets on restart, rescan or schedule change.

## Test

`npm test` runs queue tests and an integration test using temporary MP3 and FLAC tones. Tests require `ffmpeg` and `mpv` and use silent output.
