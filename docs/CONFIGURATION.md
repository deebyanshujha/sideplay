# Configuration

Everything is set in the app under **Settings** (the gear icon).

## Connecting your Spotify account

Spotify doesn't let one app ID serve the general public unless the publisher is a large
organization, so each person uses their own free developer app. It takes a few minutes.

1. Go to the [Spotify developer dashboard](https://developer.spotify.com/dashboard). The account
   that owns the app **must have Premium**.
2. Choose **Create app**. Any name and description will do.
3. Under **Redirect URIs**, add exactly `http://127.0.0.1:47823/callback`. It has to be
   `127.0.0.1`, because Spotify doesn't accept `localhost`.
4. Select **Web API** and save.
5. Copy the **Client ID**. You don't need the Client Secret, and SIDEPLAY never asks for it.
6. In SIDEPLAY: **Settings → Music**, paste the Client ID and choose **Save**, then **Connect**,
   and approve access in your browser.

Accounts other than the owner's must be added under **User Management** in the dashboard. Up
to 5 accounts can use an app in development mode.

Permissions requested: `user-read-playback-state`, `user-modify-playback-state`,
`playlist-read-private` and `playlist-read-collaborative`, plus `streaming`, `user-read-email`
and `user-read-private`, which Spotify requires before an app can play music itself.

The login is stored in Windows Credential Manager under the Client ID it belongs to, so entering
a different Client ID never affects an existing login. **Disconnect** deletes it. To revoke
access entirely, also remove the app under [Manage apps](https://www.spotify.com/account/apps/).

## Searching YouTube inside SIDEPLAY

This is optional. Without a key, pasted links play in SIDEPLAY and searches open in your browser.

1. In [Google Cloud Console](https://console.cloud.google.com/apis/library/youtube.googleapis.com),
   create a project and enable **YouTube Data API v3**.
2. Under **Credentials**, create an **API key**. Restricting it to the YouTube Data API is
   recommended.
3. In SIDEPLAY, go to **Settings → Video**, paste the key and choose **Save**. SIDEPLAY checks
   it with one request before storing it in Windows Credential Manager.

Quota: each search uses 1 unit of a default 100 per day. Durations and popular videos use 1
unit each from a separate 10,000 per day. Quotas reset at midnight Pacific time.

## AFTERGLOW

| Setting | Default | Notes |
| --- | --- | --- |
| Visualizer | Orbit | Orbit, Pulse, Particle or Flux. Keys 1 to 4 inside AFTERGLOW |
| Intensity | 70% | How strongly visuals respond |
| Brightness | 80% | Overall light |
| Screen dimming | 90% | How dark the desktop gets behind it |
| Sensitivity | 1.00× | Gain applied to the audio analysis |
| Bass range | 20–150 Hz | The band that drives the bass response |
| Colour | Violet | Used when colours don't come from the artwork |
| Take colours from the artwork | On | |
| Reduce flashing | **On** | Beats change size and motion, never sudden brightness |
| Always show controls | Off | Otherwise they fade after a few idle seconds |
| Show lyrics | On | Time-synced lyrics beside the artwork, when the song has them. L toggles them inside AFTERGLOW |
| Let the visualizer hear audio | On | Off leaves a calm light that doesn't pretend to follow the music |

**About audio capture.** Spotify and YouTube don't expose their audio to apps, so the visualizer
listens to your default output device through WASAPI loopback. That includes every app's
sound, calls too. It runs only while AFTERGLOW is open, is analysed in memory and is never
recorded or saved. AFTERGLOW shows "Listening to system audio" while it's active.

**About lyrics.** SIDEPLAY tries several free sources in turn, and sends each only the song's
title, artist and length, and only while AFTERGLOW shows lyrics:

| Source | Gives | Notes |
| --- | --- | --- |
| [LRCLIB](https://lrclib.net) | Time-synced | Open database. Asked first |
| NetEase Cloud Music | Time-synced | Good for recent Indian film music. Unofficial web endpoint |
| JioSaavn | Plain | Older and regional Indian songs. Unofficial web endpoint |
| lyrics.ovh | Plain | Last resort |

A result is used only when its song name, artist and length agree with what's playing, so a
different song with the same name isn't shown. Plain lyrics aren't time-synced: they drift at
the song's pace, and AFTERGLOW says so.

Lines are timed, words aren't, so the light sweeping across a line is an estimate of how it's
sung. If lyrics run ahead of or behind the singing, usually because a music video has an
intro, **double-click the line you're hearing**, or press **]** to show them later and **[**
to show them earlier (half-second steps, 5 seconds with Shift). AFTERGLOW says when a video's
length doesn't match the song.

## Other settings

| Setting | Default | Notes |
| --- | --- | --- |
| Show/hide shortcut | `Ctrl+Shift+Space` | Needs a modifier. It also exits AFTERGLOW |
| Look | Glass | Glass blurs the desktop behind the window, Frosted takes a tint from the wallpaper (Windows Mica), Solid is opaque |
| On startup | Restore last layout | Or floating, mini, dock, or start hidden |
| Reduce motion | Off | Removes transitions throughout, and calms AFTERGLOW |
| Always on top | On | Mini and dock always stay on top |
| Let the window fill the screen | Off | Off: Windows can't maximize SIDEPLAY or snap it over the whole desktop, and an expanded dock stays a panel (at most 60% of the screen's width and 85% of its height). Video full screen still works |
| Dock: open on hover, keep open | On, off | |
| Pause video when hidden | **Off** | Turning it on pauses YouTube while hidden or docked away |
| One player at a time | On | Starting one embedded player pauses the other |

## Files

| What | Where |
| --- | --- |
| Settings, history and queue | `%APPDATA%\com.sideplay.desktop\settings.json` |
| Log (replaced each launch) | `%LOCALAPPDATA%\com.sideplay.desktop\logs\sideplay.log` |
| Web data (cookies, cache) | `%LOCALAPPDATA%\com.sideplay.desktop\EBWebView` |
| Spotify login | Credential Manager: `SIDEPLAY/spotify/refresh-token/<Client ID>` |
| YouTube API key | Credential Manager: `SIDEPLAY/youtube/api-key` |

Deleting `settings.json` restores defaults. A file that can't be read is renamed to
`settings.corrupt.json`, and 0.1 files are upgraded automatically.
