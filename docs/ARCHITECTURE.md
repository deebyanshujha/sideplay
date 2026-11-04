# SIDEPLAY architecture

How SIDEPLAY 2.0 is built and why, including the constraints found through research and
testing. Dates matter: Spotify's rules changed during 2026.

## Overview

```
┌ Main window ───────────────────────────────────────────────┐   ┌ AFTERGLOW window ──────────┐
│ "main" webview: the React shell (bundled code only)        │   │ bundled code only          │
│   Music · Video · Settings · mini player · dock handle     │   │ fullscreen, transparent,   │
│                                                            │   │ always on top, one monitor │
│   ┌ child webview ─────────┐   ┌ child webview ─────────┐  │   │ canvas / WebGL visualizer  │
│   │ media-youtube          │   │ media-spotify          │  │   └────────────┬───────────────┘
│   │ official IFrame API    │   │ official iFrame API    │  │                │ events, and a
│   │ no IPC permissions     │   │ no IPC permissions     │  │                │ Channel of audio frames
│   └────────────────────────┘   └────────────────────────┘  │                │
└──────────────┬─────────────────────────────────────────────┘                │
               │ Tauri commands (per-webview capabilities)                    │
┌ Rust core ───┴──────────────────────────────────────────────────────────────┴───┐
│ window_manager  layouts, dock, fullscreen, geometry   afterglow   overlay window  │
│ surfaces        player webviews, media:// scheme      audio       WASAPI → FFT    │
│ services        URL policy, Spotify, YouTube Data API persistence settings, creds │
└───────────────────────────────────────────────────────────────────────────────────┘
```

| Path | Purpose |
| --- | --- |
| `src/app` | Shell and title bar |
| `src/design` | Design system: controls, artwork crossfade |
| `src/media/session.ts` | Which source is "now playing", and the AFTERGLOW bridge |
| `src/features/music`, `video` | The two sections, each a module with a store outside React |
| `src/features/afterglow` | The overlay app and its four renderers |
| `src/modules` | Module contract, registry and lifecycle host |
| `src-tauri/src/audio` | Loopback capture (`mod.rs`) and analysis (`analysis.rs`) |
| `src-tauri/src/afterglow.rs` | The overlay window |
| `src-tauri/src/surfaces` | Player webviews and the `media://` scheme |
| `src-tauri/src/services` | `media_url.rs`, `youtube_api.rs`, `spotify/` |

## The V1 audit, and the media lifecycle fix

Measured on V1 before changing anything (see `scripts/e2e`):

| V1 situation | What happened | Cause |
| --- | --- | --- |
| OS minimize, 8 s | Kept playing | — |
| Hide (shortcut or X), 8 s | **Paused** | `pauseVideoOnHide` defaulted to on |
| Browse → mini → back | **Reloaded from the start** | The browse webview was destroyed when its view unmounted |
| Leave a paused video for 60 s | **Player destroyed** | Disposal checked "playing", not "loaded" |

The player webview itself was already persistent: it survived resizing and layout changes,
because it's a native child webview that is only moved, never recreated. 2.0 keeps that and
fixes the policies around it:

- **Hiding stops nothing.** `pauseVideoOnHide` defaults to off. Settings version 2 migrates
  existing files so it's off for V1 users too, and the setting remains available.
- **Browse mode is gone.** The brief asked for a purpose-built video experience instead, and the
  browse webview was the main source of reloads.
- **Sessions outlive views.** The video and music stores live outside React. A module holding
  loaded media (`hasSession()`) is never disposed. Its player webview closes only when the
  user closes the player.
- **One player, many views.** The discover card, watch view, mini player and fullscreen all
  position the same webview with `useSurfaceSlot`. Moving it never reloads it.

`scripts/e2e/run.mjs` marks the live player page and checks the mark survives minimize, hide,
mouse resize, mini mode, section changes, settings, discover/watch, fullscreen and 65 seconds
paused in another section. It also checks that the playback position kept advancing.

## Security

Third-party player scripts never run in a privileged webview. Each player has its own
origin (`https://media.localhost`) with no permissions. Commands reach it as `eval` of
rendered JSON containing only validated IDs. Events come back as POSTs to its own origin, which
Rust checks against a closed schema (`deny_unknown_fields`, 2 KB limit) before re-emitting them.

Capabilities are scoped by webview label, because a window-scoped capability would also match
the child webviews in that window (`tauri/src/ipc/authority.rs`).

| Webview | May call |
| --- | --- |
| `main` | Every app command except audio streaming and the overlay's own `afterglow_ready` |
| `afterglow` | Read settings, update settings, stream audio, show and close itself |
| Players | Nothing |

`build.rs` declares every command through `AppManifest`, so app commands are under the ACL. An
invoke handler that rejects any other webview label is a second layer. The end-to-end suite
tries forbidden calls from the player and from the overlay.

Credentials are kept in Windows Credential Manager. Spotify refresh tokens are stored per
Client ID (`SIDEPLAY/spotify/refresh-token/<id>`), since a token only works with the client that
obtained it. That means changing the Client ID can't send one app's token to another, which
Spotify would answer with `invalid_grant` and SIDEPLAY would read as a revoked login. A V1
token is moved to its Client ID's entry on first start.

## AFTERGLOW

### The overlay

An ordinary application window: borderless, transparent, always on top, outside the taskbar,
sized to the full bounds of the monitor SIDEPLAY is on (covering the taskbar). It's created on
entry and closed on exit, so nothing about the desktop is modified. The page fades a dark layer
in over 900 ms, so the desktop dims rather than cutting to black. If the page fails to report
ready within 3 seconds, the window is closed.

Ways out: Esc (handled in the overlay), the global shortcut (handled natively, with a forced
close after 900 ms in case the page has stopped responding), and the exit button.

The overlay doesn't play media. The shell publishes the focused source's now-playing state to
it, and it sends commands back. It shows whatever is playing: Spotify account playback, the
Spotify embed or YouTube.

### The audio pipeline

```
default output device ─ WASAPI loopback (event-driven, 48 kHz float, stereo)
  → mono ring buffer (last 2048 samples, memory only)
  → Hann window → 2048-point real FFT (realfft)
  → 32 log-spaced bands, 30 Hz to 16 kHz, one shared automatic gain with treble tilt
  → bass energy in a configurable range (default 20–150 Hz)
  → kick onsets: bass jumping above 1.45× its ~0.7 s average, with a refractory period
  → broadband level (RMS)
  → attack/release smoothing → Channel to the overlay at ~60 Hz
```

Capture starts only when the overlay asks for it and stops when it closes. Its indicator
reads "Listening to system audio". Nothing is recorded. The visualizer can't read Spotify or
YouTube audio directly: both play in cross-origin iframes that expose no samples. That's why
it listens to the output device, which includes other apps. Settings say so.

`scripts/e2e/audio.mjs` checks the analysis against real playback. It must be active while a
video plays, fall silent when it's paused and return on resume.

**Not offered: SIDEPLAY-only capture.** Windows process loopback
(`AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK` with the process tree included) was
implemented and tested. Windows delivered about 100 packets a second, none marked silent, but
every sample was zero while the WebView2 players were audibly playing. Both the float and the
16-bit formats from Microsoft's sample behaved the same way. The option was removed rather than
shipped broken.

### Rendering and flash safety

Orbit, Pulse and Particle draw on Canvas 2D at up to 1.5× device pixels. Flux is a WebGL
fragment shader rendered at half resolution. All four read one `Signal` that is derived only
from analysis frames. Time drives nothing but a slow ambient drift that exists in silence too.
Particle positions are seeded randomly once, and from then on only audio energy moves them.

With "Reduce flashing" (on by default), the global light level can change by at most 2% of full
scale per frame, and kicks change size and motion but never brightness. The render loop exists
only while the overlay window exists.

## YouTube

- **Playback:** official IFrame Player API with `fs=0`. SIDEPLAY's own fullscreen fills the
  monitor, which YouTube's button couldn't do from inside a child webview.
- **Search:** optional, through the official YouTube Data API v3 with the user's own key. Search
  is 1 unit from its own default allowance of 100 a day, and details and popular videos are 1
  unit each from the shared 10,000. Results are requested with `videoEmbeddable=true`. Without a
  key, searches open in the default browser and pasted links play in SIDEPLAY.
- **Referer:** YouTube needs a Referer, or embeds fail with error 153. The player page sends
  `Referrer-Policy: strict-origin-when-cross-origin`, and YouTube accepts its origin today.
- **Rules followed:** viewport at least 200x200, nothing drawn over the player, no scraping, no
  downloading, no ad blocking.

## Spotify

Researched in November 2026: [quota modes], [February 2026 migration guide], [July 2026 changelog].

- **Development mode:** the app owner needs Premium, at most 5 allowlisted users can use it,
  and quotas are per developer account. Extended quota is limited to organizations, so each
  user brings their own Client ID.
- **Account mode** uses PKCE with no secret. It plays inside SIDEPLAY through the Web
  Playback SDK, and can also control the user's other devices. "Open Spotify" launches the
  desktop app through the `spotify:` protocol, or the web player when that isn't registered.
- **The Web Playback SDK** makes SIDEPLAY a Spotify device named "SIDEPLAY". Verified on a real
  development-mode app in November 2026: it connects, plays, and keeps playing and changing
  tracks while the window is hidden or minimized. How it's wired:
  - It runs in its own player webview (`kind=device`), with no IPC, like the other players.
    Its CSP allows only `sdk.scdn.co` for scripts and frames.
  - The SDK asks for a token through the page's event channel; the native side answers by
    evaluating the token into that one webview. Tokens never pass through the shell, and the
    refresh token never leaves Rust.
  - The webview is a 1×1 transparent pixel rather than hidden: in a hidden page the SDK
    creates its media player but never starts loading audio.
  - It identifies as Chrome. As Edge, the SDK chooses PlayReady and stalls; as Chrome it uses
    Widevine, which WebView2 supports (keys and sessions verified in the SDK's frame).
  - Playlists play on it by `device_id`. Controls go through the Web API, and the page only
    reports that something changed, after which the shell reads the full state.
- **Embedded mode** is the official iFrame API. Signed out it plays previews. Its script needs
  `eval`, so only the Spotify player page's CSP allows `'unsafe-eval'`.

## Lyrics

- **Sources,** from Rust (`services/lyrics.rs`), each with one retry on a server error:
  LRCLIB and NetEase together (time-synced), then a looser LRCLIB query, then JioSaavn and
  lyrics.ovh together (plain). NetEase and JioSaavn are unofficial public web endpoints and
  may change. Credit lines ("作词 : …") are dropped from LRC. Hits and genuine misses are
  cached in memory; misses during an outage aren't. Only the overlay may call `lyrics_find`.
- **Matching:** YouTube titles are split into artist and song and cleaned of upload noise
  ("Official Video", "[4K]", "| Album", featured artists, " - From …"). A candidate must have
  the same name once bracketed parts are set aside, the same kind of take (live, remix,
  acoustic, lofi, slowed…), and a shared artist, or failing that a length within 2 s. Then
  the closest length wins, which usually picks a version timed to the music video when one
  exists. More than 150 s apart is a different recording (15 s for plain lyrics).
- **Timing:** the overlay extrapolates the position from the last report, adds a 0.25 s lead,
  and finds the line by binary search every frame. It stops while a player is buffering.
  React re-renders only when the line changes; the sweep and break countdown are CSS
  variables written per frame. LRC times lines, not words, so the sweep is an estimate.
- **Re-timing:** double-clicking a line (a double-click, so a click that only wakes the
  controls can't re-time anything) or [ and ] set the offset for that song.
- **Not shipped: aligning to the audio.** A detector for centred energy in the voice range
  was built and correlated against when the lyrics say someone sings. It found exact offsets
  on synthetic songs, but on real recordings the correct offset scored poorly (0.04 against
  0.22 for wrong ones on a song verified by hand) with rival peaks, so it was removed rather
  than risk moving correct lyrics. YouTube captions would be the other route; reading them
  requires the owner's authorization or scraping YouTube, so it isn't used.
- **Bass:** the render loop writes the analysed bass to `--pulse`. The current line's glow
  follows it, unless flashing is reduced; the line also scales slightly, which never
  re-wraps text the way animating letter spacing did.

[quota modes]: https://developer.spotify.com/documentation/web-api/concepts/quota-modes
[February 2026 migration guide]: https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide
[July 2026 changelog]: https://developer.spotify.com/documentation/web-api/references/changes/july-2026

## Windows behaviour the code depends on

Found by testing on real Windows:

- `get_webview_window` returns `None` once a window has a second webview, so the window manager
  uses `get_window`.
- `shadow: true` on an undecorated window adds an invisible 9-10 px frame. It's disabled, and
  DWM is asked for rounded corners directly.
- `set_size` adds a frame allowance even with no frame. `apply_rect` measures and corrects.
- Tao's `is_focused` goes stale while a child webview has focus, so dock behaviour uses
  `GetForegroundWindow`.
- Collapsing the dock hands focus to the next real window. A focused handle would otherwise
  stop the dock from auto-collapsing.

## Testing

| Command | What it covers |
| --- | --- |
| `cargo test` | Geometry, URL policy, settings and migration, credentials, OAuth, Spotify and YouTube API handling (against a scripted local server), and audio analysis on synthetic signals |
| `node scripts/e2e/run.mjs` | The real app through CDP and Win32, including every lifecycle case above |
| `node scripts/e2e/audio.mjs` | The visualizer against real audio. Not muted, briefly plays sound |
| `node scripts/e2e/installer.mjs` | Silent install, launch, uninstall |
| `node scripts/perf/measure.mjs` | The real process tree, state by state |
