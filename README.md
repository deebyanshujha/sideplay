# SIDEPLAY

**Your desktop. Your entertainment. One window.**

A Windows companion for music and video in one floating window, with **AFTERGLOW**, a
fullscreen mode where visuals react to the music you're hearing.

Built with Tauri 2, Rust, React and TypeScript on the system's WebView2.

## Install

Run `SIDEPLAY_0.2.2_x64-setup.exe`. It installs for the current user, without administrator
rights. WebView2 ships with Windows 11 and is downloaded on older systems. The installer isn't
code-signed yet, so SmartScreen may warn the first time.

Upgrading from 0.1 keeps your settings and Spotify login.

## Using it

| | |
| --- | --- |
| Show or hide | `Ctrl+Shift+Space` from anywhere, or the tray icon |
| AFTERGLOW | The sparkle button. Esc or the same shortcut leaves it |
| Mini player | Arrows button in the title bar |
| Edge dock | Panel button docks to the nearest edge. Drag the handle's grip to move it |
| Quit | Tray menu, or Settings → Privacy → Quit. The X only hides the window |

**Playback never stops because of the window.** Hiding, minimizing, resizing, switching
sections, mini mode, fullscreen and opening AFTERGLOW all leave the current video or track
playing. Only closing the player ends it.

### Music

- **My Spotify** plays your whole Spotify library inside SIDEPLAY, with no Spotify app or
  browser needed: SIDEPLAY shows up in Spotify as a device of its own. It has controls,
  shuffle, repeat, volume, and a device picker to move playback to your phone or a speaker.
  Search defaults to Albums, with filters for Songs and Playlists. Play album opens the track
  list, and picking a track starts playback there in the album's sequence. Your Spotify
  playlists and Liked Songs have their own tabs. If Spotify asks for library access, reconnect
  from Liked Songs. Account mode needs a Spotify app of your own, and the
  account needs Premium. See [Configuration](docs/CONFIGURATION.md).
- **Embedded player** plays any Spotify link inside SIDEPLAY, with no setup. Signed out, it
  plays previews.

### Video

Paste a YouTube link to play it. The discover page keeps your recently played videos, your
queue and, with a YouTube API key, search and popular videos. The watch view has the full
controls and fullscreen. Without a key, searches open in your browser.

### AFTERGLOW

*Let the music take over.* The screen dims, the artwork moves to the centre, and one of four
visualizers (Orbit, Pulse, Particle or Flux) follows the real audio. It takes colour from the
artwork, or uses one you pick. Press 1 to 4 to change style, Space to play or pause, and Esc to
leave. The left and right arrows seek by five seconds. Hold Shift to skip tracks.

**Lyrics** appear beside the artwork, in time with the song, when it has synced lyrics. The line
being sung is sharp and lit by a sweep of light that moves with it, the lines around it fall
out of focus with distance, and the current line breathes with the bass. Breaks show three
dots that fill up until the singing starts again. Lyrics come from four free sources, so
most Indian songs have them too. L shows or hides them; double-click the line you're hearing,
or use **[** and **]**, to re-time them. Turn them off under Settings → AFTERGLOW.

The visualizer listens to what your PC is playing, through Windows' loopback capture, so it
reacts to all system audio, other apps included. Nothing is recorded. You can turn capture off
in Settings.

## Documentation

- [Configuration](docs/CONFIGURATION.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Architecture and service limits](docs/ARCHITECTURE.md)
- [Performance measurements](docs/PERFORMANCE.md)
- [Status and known gaps](docs/PROGRESS.md)

## Development

Requires Rust (stable), Node.js 22 or later and the Visual Studio C++ build tools.

```powershell
npm install
npm run tauri dev        # run with hot reload
npm run tauri build      # release build and installer
```

| Test | |
| --- | --- |
| `cd src-tauri; cargo test` | Native unit tests |
| `node scripts/e2e/run.mjs` | The real app on your desktop, muted (build with `npx tauri build --debug --no-bundle` first) |
| `node scripts/e2e/audio.mjs` | AFTERGLOW against real audio. **Not muted**: briefly plays sound at 15% volume |
| `node scripts/e2e/installer.mjs` | Install, launch and uninstall the package |
| `node scripts/perf/measure.mjs` | Resource use of the release build |

The end-to-end tests move the mouse, press keys and send the global shortcut, so leave the
machine alone while they run. Your settings are restored afterwards.
