# Troubleshooting

The log is at `%LOCALAPPDATA%\com.sideplay.desktop\logs\sideplay.log`. It never contains tokens or keys.

## Window and shortcut

**The window disappeared.** The X hides rather than quits. Press `Ctrl+Shift+Space` or click the
tray icon, which may be under the `^` arrow in the taskbar.

**The shortcut does nothing.** Another program holds it. Settings will say so; choose another.
Global shortcuts also can't fire while an app running as administrator has focus.

**The window covered the whole desktop and wouldn't go back.** Fixed: earlier versions saved a
maximized or snapped size as the window's normal size. SIDEPLAY now puts such sizes back to
normal by itself. To allow maximizing, turn on **Settings → Window → Let the window fill the
screen**.

**The window is off-screen after unplugging a monitor.** SIDEPLAY moves it back at the next
launch. If not, quit from the tray and delete `settings.json`.

## Playback

**A video stopped when I hid the window.** Check **Settings → Playback → Pause video when
hidden**. It's off by default, so hiding, minimizing and resizing change nothing.

**A video started over.** It shouldn't happen from anything you do to the window. If it does,
note what you did, and check the log for the player page reloading. Closing the player (the X
beside the video) does end the session on purpose.

## AFTERGLOW

**How do I get out?** Esc, the show/hide shortcut, or the X in the top-right corner. The
shortcut always works, even if the overlay stops responding.

**The visuals don't move with the music.**
- Check that the corner says **Listening to system audio**. If it says capture is off, turn on
  **Let the visualizer hear audio**.
- Music must be audible on your **default** output device. Loopback captures only that device,
  so audio routed to another device or muted at the source gives it nothing to hear.
- For very quiet or bass-light music, raise **Sensitivity** or widen the bass range.

**It reacts to other sounds too.** Yes: it listens to everything the output device plays,
because Spotify and YouTube don't let apps read their audio. A SIDEPLAY-only option was
tested, but Windows returned silence for SIDEPLAY's players, so it isn't offered.

**Too much flashing.** Keep **Reduce flashing** on, which is the default. Lower intensity and
brightness, or turn on **Reduce motion**.

**No lyrics.** None of the four sources had this song under its name, artist and length.
AFTERGLOW says so. "… isn't answering right now" means the sources are briefly unavailable;
SIDEPLAY tries again by itself.

**Lyrics run ahead of or behind the singing.** Usually a music video with an intro or a
different edit. Double-click the line you're hearing, or press **]** to show them later or
**[** for earlier (Shift for bigger steps).

**The lyrics say "Not time-synced".** Only plain lyrics exist for this song. They scroll at the
song's pace but can't follow the singing.

**It's on the wrong monitor.** AFTERGLOW opens on the monitor the SIDEPLAY window is on. Move
the window first.

## YouTube

**"This video can't play here."** The owner may have disabled embedding, or the video is
private or removed. YouTube uses similar codes for all of these. Open it on YouTube to see why.

**Search opens my browser.** No API key is set. See [Configuration](CONFIGURATION.md).

**"Today's YouTube search quota is used up."** The default is 100 searches a day, and it resets
at midnight Pacific time. Pasting links still works.

**"Couldn't reach YouTube."** Check the connection, then press retry.

## Spotify

| Message | What to do |
| --- | --- |
| Add your Spotify Client ID | See [Configuration](CONFIGURATION.md) |
| Spotify doesn't recognize this Client ID | Copy it again from the dashboard |
| `INVALID_CLIENT: Invalid redirect URI` on Spotify's page | Add `http://127.0.0.1:47823/callback` exactly |
| Port 47823 is in use | Close the program using it (`netstat -ano \| findstr 47823`) |
| isn't on the app's allowlist | Add the account under User Management in the dashboard |
| Spotify only allows playback control with Premium | Upgrade, or use the embedded player |
| No active Spotify device | Pick a playlist to play it in SIDEPLAY, or choose a device |
| Spotify accepted that, but … didn't respond | The device ignored the command. The browser web player does this when its tab is asleep: click the tab once, or install the Spotify app |
| used up its Spotify API quota | Wait. The embedded player still works |
| Your Spotify login is no longer valid | Choose **Reconnect** |

**Music plays somewhere else instead of in SIDEPLAY.** SIDEPLAY appears in Spotify as its own
device, called **SIDEPLAY**, and picking a playlist plays it there. If music is playing on
another device, open the device list under the player and choose SIDEPLAY.

**"The player inside SIDEPLAY didn't start".** It needs a connection to Spotify; choose
**Retry**. If it keeps failing, use the embedded player, or play on another device.

**"Spotify needs one more permission".** Your login is from before SIDEPLAY could play music
itself. Choose **Reconnect** once.

**Next, shuffle or repeat does nothing on another device.** SIDEPLAY checks that the device
actually carried out the command and tells you if it didn't. Spotify's browser web player
ignores commands while the browser has put its tab to sleep. SIDEPLAY's own device doesn't
have this problem.

**Only previews play in the embedded player.** Sign in through the player's own login button.

## Look

**The window isn't see-through.** Glass needs Windows' **Transparency effects** (Settings →
Personalization → Colors). With them off, Windows draws it solid. Battery saver can turn them off
too.

**Text is hard to read over a bright desktop.** Choose **Frosted** or **Solid** under
**Settings → General → Look**.

## Installing

**SmartScreen warning.** The installer isn't code-signed. Choose **More info → Run anyway** if
you trust its source.

**WebView2 error.** Install the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).
