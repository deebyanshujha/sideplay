# Status

Last updated 2 November 2026. Phase 1 is implemented. The gaps below are what remains
unverified or unfinished.

## Verified

Against the release build on Windows 11, with `node scripts/e2e/run.mjs` (53 of 53 passing),
`cargo test` and `node scripts/e2e/installer.mjs`.

| Area | What was checked |
| --- | --- |
| Window | Launch, size, always-on-top style, real mouse move and resize, restart persistence |
| Shortcut | Hide and restore with another app focused, change it, refuse an invalid one |
| Lifetime | X hides and keeps running, a second launch reveals the first, corrupt settings recover |
| Mini | All variants resize and return exactly; the same player continues without reloading |
| Dock | All four edges inside the work area, click, hover, pin, focus, real handle drag, restart |
| YouTube | Real playback, pause, seek, volume, playlist, unavailable video, offline and retry |
| Browse | Real site, back, forward, reload, search, blocked navigation, handoff to the player |
| Spotify embed | Track, album, playlist and show load; real playback events; mini control |
| Hiding | YouTube auto-pauses and resumes, or continues if set; Spotify keeps its playing state |
| OAuth flow | Forged state rejected, cancel frees the port, no secret in any request |
| Security | Player and live YouTube pages can't invoke commands; forged player events are refused |
| Installer | Silent install, the installed copy runs, silent uninstall removes it |

## Not verified

**Needs your Spotify developer app and account, so it has never run against real Spotify:**

- Completing OAuth, and everything after it: playback state, controls, search, playlists,
  devices and token refresh. This logic is tested only against a scripted local server, built
  from Spotify's documentation. Real responses may differ, so expect possible fixes here.
- Premium, allowlist and quota errors from the real service.

**Needs a signed-in account:**

- Full-track playback in the Spotify embed. Signed out, it plays previews. Widevine reports as
  available, and login popups are allowed, but neither path was exercised.
- Google sign-in in Browse mode. Google may refuse it in an embedded browser.

**Couldn't be tested on this machine:**

- Multiple monitors. There's one display here, so this is covered only by geometry unit tests.
- Scale factors other than 125%, and Windows 10.

**Not covered by the automated tests:**

- Audible output. Tests run muted and rely on the players' reported state and position, so
  listen once to confirm audio continues while hidden.
- The tray icon and its menu. They're built at startup without error but were never clicked.
- Removal from the taskbar in mini and dock layouts. Windows offers no simple way to query this.

## Known limits and open questions

- The installer isn't code-signed, so SmartScreen may warn.
- Each user needs their own Spotify developer app, because of Spotify's 2025-2026 rules.
- YouTube accepts the player's `https://media.localhost` origin today, but its guidance asks
  for an HTTPS Referer based on a registered app ID. If error 153 appears later, start there.
- Check YouTube's terms before distributing with background playback enabled. It's off by
  default and offered as a preference, as the brief asked.
- Browse mode's Back and Forward are always enabled, as the page's history isn't exposed.
- Spotify's embed API has no volume or next/previous control, so those aren't offered there.
- The `Pin` control applies to the layout you're in: stay-on-top when floating, and keep-open
  when docked.

## To continue

1. Follow [Configuration](CONFIGURATION.md) to create a Spotify app, connect, and run through
   Account remote. Fix whatever real responses reveal.
2. Sign in to the Spotify embed and check full-track playback.
3. Test on a second monitor and at 100% and 150% scale.
4. Add code signing before any public release.
