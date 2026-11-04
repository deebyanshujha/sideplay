# Performance measurements

Measured with `node scripts/perf/measure.mjs` against the release build on 2 November 2026.

**Machine:** Windows 11 (10.0.26300), one 1920x1080 display at 125% scale, WebView2 156.
**Method:** the script sums the app and every WebView2 process it spawned. After each state
settles (12 s), CPU is averaged over 20 s, as a share of all logical CPUs. Audio is muted with
a browser flag, which may slightly understate the cost of audio output. This is a single run,
and YouTube and Spotify serve different content over time, so treat these as rough figures.

| State | Processes | Private (MB) | Working set (MB) | App process (MB) | CPU (% of all cores) |
| --- | --: | --: | --: | --: | --: |
| Idle, floating, nothing loaded | 7 | 157 | 366 | 28 | 0.02 |
| Idle, mini | 7 | 156 | 371 | 28 | 0.08 |
| YouTube playing, floating | 10 | 398 | 764 | 33 | 1.61 |
| YouTube playing, mini | 10 | 379 | 751 | 33 | 1.47 |
| YouTube hidden, auto-paused (default) | 10 | 360 | 730 | 34 | 0.18 |
| YouTube hidden, still playing (preference off) | 10 | 411 | 783 | 34 | 1.47 |
| After closing YouTube | 8 | 228 | 508 | 34 | 0.01 |
| Spotify embed playing, floating (preview, 15 s sample) | 11 | 439 | 826 | 34 | 1.56 |
| Spotify embed playing, hidden (preview, 15 s sample) | 11 | 415 | 805 | 34 | 0.27 |
| YouTube browse open, Spotify player still open | 14 | 627 | 1167 | 35 | 0.45 |

Other sizes: installer 2.0 MB, `sideplay.exe` 5.5 MB, frontend entry bundle 71 KB gzipped.

## Reading the numbers

- **Private memory is the fairer figure.** Working set counts memory shared between WebView2
  processes once per process, so its total overstates real use.
- **Most of the memory is WebView2, not SIDEPLAY.** The app process is about 30 MB. The rest
  is the browser engine, and YouTube's and Spotify's own pages.
- **It isn't tiny.** About 157 MB private while idle is well above a native utility. That's
  the cost of a web engine, and the reason to use the system's shared WebView2 runtime is the
  small install rather than a small memory footprint.
- **Idle CPU is close to zero,** which was the main goal for something left running all day.
- **Closing a player doesn't return everything.** 360 MB dropped to 228 MB after closing
  YouTube, not back to 157 MB, because WebView2 keeps some processes and caches.
- **Hiding cuts CPU for the Spotify embed** (1.56% to 0.27%) as rendering stops. Hidden YouTube
  stays at 1.47% with its preference off, since video decoding continues.
- **Browse mode is the most expensive state,** as expected for the full YouTube site. Leaving
  it closes that webview.

The 1.6 s to first window in the run included the test harness starting up, so it's an upper
bound rather than a precise startup time.

## Running it again

```powershell
npx tauri build --no-bundle
node scripts/perf/measure.mjs
```

It writes the table to `test-artifacts/perf.md`. Network is required.

## Efficiency measures in the code

- Module code loads on first use. Players are created when something is played, not at launch.
- A suspended, silent module closes its webview after 60 seconds.
- Account polling runs only while that view is open and the window is visible, slows down when
  nothing is playing and honours `Retry-After`.
- The YouTube position timer exists only while playing and visible.
- Spotify's frequent playback events are limited to one a second, plus state changes.
- The dock's cursor polling runs only while an unpinned dock is open.
- Framer Motion was left out, since CSS transitions covered everything needed.
