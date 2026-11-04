// End-to-end tests for SIDEPLAY 2.0, against the real executable on real Windows.
// Needs network access. Spotify account login isn't completed here: that needs a
// real developer app and account. These tests never touch the stored login.
//
//   node scripts/e2e/run.mjs [path-to-exe] [--only=substring]
//
// This drives your actual desktop: it moves the mouse, sends the global hotkey and
// Esc, and may open a browser tab. Audio is muted. Settings are moved aside for the
// run and put back afterwards.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { artifacts, click, connect, fill, isPlayer, isShell, launch, PORT, root, sleep, targets, waitFor, win32 } from "./lib.mjs";

const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith("--only="))?.slice(7);
const exe = args.find((a) => !a.startsWith("--")) ?? join(root, "src-tauri/target/debug/sideplay.exe");

const configDir = join(process.env.APPDATA, "com.sideplay.desktop");
const settingsFile = join(configDir, "settings.json");
const settingsBackup = join(configDir, "settings.e2e-backup.json");

const VIDEO = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"; // Big Buck Bunny, Blender Foundation
const SECOND_VIDEO = { id: "eRsGyueVLvQ", title: "Sintel", channel: "Blender", thumbnail: "https://i.ytimg.com/vi/eRsGyueVLvQ/mqdefault.jpg", durationSeconds: 888 };
const MISSING_VIDEO = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
const TRACK = "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC";
const VIDEO_INPUT = 'input[aria-label^="Paste a YouTube"], input[aria-label^="Search YouTube"]';
const SPOTIFY_INPUT = 'input[aria-label^="Paste a Spotify"]';

mkdirSync(artifacts, { recursive: true });

let child;
let shell;
let pid;
const results = [];
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function near(actual, expected, tolerance, label) {
  assert(Math.abs(actual - expected) <= tolerance, `${label}: expected about ${expected}, got ${actual}`);
}

const win = () => win32("window", { ProcessId: pid });
const overlayWin = () => win32("overlay", { ProcessId: pid });
const shot = (name) => win32("screenshot", { ProcessId: pid, Path: join(artifacts, `${name}.png`) }).catch(() => {});
const text = () => shell.eval("document.body.innerText");
const waitText = (needle, timeout = 20000) => waitFor(async () => (await text()).includes(needle), { timeout, what: `text "${needle}"` });
const exists = (selector) => shell.eval(`!!document.querySelector(${JSON.stringify(selector)})`);
const seekValue = () => shell.eval(`Number(document.querySelector('input[aria-label="Seek"]')?.value ?? -1)`);

// Errors become plain objects inside the page, since CDP would flatten them to text.
const invoke = async (cmd, a = {}) => {
  const out = await shell.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(a)}).then((value) => ({ value }), (error) => ({ error }))`);
  if ("error" in out) throw out.error;
  return out.value;
};
const radio = (label) => shell.eval(`[...document.querySelectorAll('[role=radio]')].find(b => b.textContent === ${JSON.stringify(label)}).click()`);
const buttonByText = (t) => shell.eval(`[...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(${JSON.stringify(t)})).click()`);
const isOverlay = (t) => t.type === "page" && t.url.startsWith("https://tauri.localhost") && t.title.includes("AFTERGLOW");

async function nav(section) {
  await waitFor(() => exists('nav[aria-label="Sections"]'), { what: "section navigation" });
  await shell.eval(`[...document.querySelectorAll('nav[aria-label="Sections"] button')].find(b => b.textContent.trim() === ${JSON.stringify(section)}).click()`);
  await sleep(350);
}

async function start() {
  child = launch(exe);
  pid = child.pid;
  shell = await connect(isShell, 30000);
  await waitFor(async () => (await win()).found, { what: "main window" });
}

async function startVisible() {
  await start();
  await waitFor(async () => (await win()).visible, { what: "visible window" });
  await sleep(600);
}

async function stop() {
  shell?.close();
  shell = undefined;
  child?.kill();
  child = undefined;
  await waitFor(
    async () => {
      try {
        await targets();
        return false;
      } catch {
        return true;
      }
    },
    { what: `port ${PORT} to close`, timeout: 20000 },
  );
}

async function restart() {
  await sleep(900);
  await stop();
  await startVisible();
}

async function freshState() {
  await stop();
  rmSync(settingsFile, { force: true });
  await startVisible();
}

/** Plays the test video and waits until it really advances. */
async function playVideo(url = VIDEO) {
  await nav("Video");
  if (await exists('button[aria-label="Close player"]')) await click(shell, "Close player");
  await fill(shell, VIDEO_INPUT, url, true);
  const player = await connect(isPlayer("youtube"));
  await waitFor(async () => (await seekValue()) > 0.5, { timeout: 30000, what: "playback to start" });
  return player;
}

/** Marks the live player page. If it's ever reloaded or recreated, the mark is gone. */
async function mark(player) {
  const token = String(Math.random());
  await player.eval(`window.__lifecycleMark = ${JSON.stringify(token)}`);
  return async (label) => {
    const value = await player.eval(`window.__lifecycleMark`).catch(() => "page gone");
    assert(value === token, `${label}: the player page was reloaded or destroyed`);
  };
}

async function advancesBy(seconds, during) {
  const before = await seekValue();
  await during();
  const after = await waitFor(async () => {
    const v = await seekValue();
    return v > before + seconds ? v : null;
  }, { timeout: 6000, what: `position to advance by ${seconds}s` });
  return after - before;
}

// =============================================================== native foundation

test("launches visible, on top, focused, at the requested size", async () => {
  const w = await win();
  assert(w.visible && w.topmost && w.foreground, JSON.stringify(w));
  const scale = await shell.eval("devicePixelRatio");
  near(w.w, 420 * scale, 2, "width");
  near(w.h, 660 * scale, 2, "height");
  await shot("2-launch");
});

test("navigation is MUSIC and VIDEO, with no Player/Browse tabs", async () => {
  const sections = await shell.eval(`[...document.querySelectorAll('nav[aria-label="Sections"] button')].map(b => b.textContent.trim())`);
  assert(JSON.stringify(sections) === '["Music","Video"]', JSON.stringify(sections));
  await nav("Video");
  const radios = await shell.eval(`[...document.querySelectorAll('[role=radio]')].map(b => b.textContent)`);
  assert(!radios.includes("Browse") && !radios.includes("Player"), `old tabs present: ${radios}`);
});

test("stay-on-top toggle changes the real window style", async () => {
  await click(shell, "Stop staying on top");
  await waitFor(async () => !(await win()).topmost, { what: "topmost off" });
  await click(shell, "Stay on top");
  await waitFor(async () => (await win()).topmost, { what: "topmost on" });
});

test("global shortcut hides and restores while another app has focus", async () => {
  await win32("hotkey");
  await waitFor(async () => !(await win()).visible, { what: "hidden by hotkey" });
  const hidden = await win();
  assert(hidden.foregroundHandle !== hidden.handle, "hidden window kept focus");
  await sleep(400);
  await win32("hotkey");
  await waitFor(async () => (await win()).visible && (await win()).foreground, { what: "restored with focus" });
});

test("the shortcut can be changed, and an invalid one is refused", async () => {
  assert((await invoke("shortcut_set", { accelerator: "Ctrl+Alt+Shift+KeyJ" })).registered, "not registered");
  const failure = await invoke("shortcut_set", { accelerator: "NotAKey+Nope" }).catch((e) => e);
  assert(failure.code === "shortcut_invalid", JSON.stringify(failure));
  await invoke("shortcut_set", { accelerator: "Ctrl+Shift+Space" });
});

test("the close button hides and the app keeps running", async () => {
  await click(shell, "Hide (keeps playing)");
  await waitFor(async () => !(await win()).visible, { what: "hidden" });
  assert(child.exitCode === null, "process exited");
  await win32("hotkey");
  await waitFor(async () => (await win()).visible, { what: "restored" });
});

test("the minimize button minimizes, and the window restores exactly", async () => {
  const before = await win();
  await click(shell, "Minimize");
  await waitFor(async () => {
    const w = await win();
    return w.x < -10000 || !w.visible || w.w < 200;
  }, { what: "minimized", timeout: 5000 });
  await win32("restore", { ProcessId: pid });
  await waitFor(async () => {
    const w = await win();
    return w.x === before.x && w.y === before.y && w.w === before.w && w.h === before.h;
  }, { what: "restored rect" });
});

test("a second launch reveals the existing instance", async () => {
  await click(shell, "Hide (keeps playing)");
  await waitFor(async () => !(await win()).visible, { what: "hidden" });
  const second = launch(exe);
  await waitFor(() => second.exitCode !== null, { what: "second instance to exit", timeout: 15000 });
  await waitFor(async () => (await win()).visible, { what: "first instance revealed" });
});

test("real mouse drag moves the window and it survives a restart", async () => {
  const before = await win();
  // Grab the empty middle of the title bar, which is the drag region.
  const spot = await shell.eval(`(() => { const r = document.querySelector('header > div.flex-1[data-tauri-drag-region]').getBoundingClientRect(); return [(r.left + r.width / 2) * devicePixelRatio, (r.top + r.height / 2) * devicePixelRatio]; })()`);
  const fromX = before.x + Math.round(spot[0]);
  const fromY = before.y + Math.round(spot[1]);
  await win32("drag", { X: fromX, Y: fromY, ToX: fromX - 220, ToY: fromY + 60 });
  const moved = await waitFor(async () => {
    const w = await win();
    return w.x !== before.x ? w : null;
  }, { what: "window to move" });
  await restart();
  const after = await win();
  assert(after.x === moved.x && after.y === moved.y && after.w === moved.w && after.h === moved.h, JSON.stringify([moved, after]));
});

test("preferences persist across a restart", async () => {
  await invoke("prefs_update", { patch: { reducedMotion: true, afterglow: { style: "flux" } } });
  await restart();
  assert((await shell.eval("document.documentElement.dataset.reducedMotion")) === "true", "reduced motion not restored");
  assert((await invoke("get_bootstrap")).prefs.afterglow.style === "flux", "afterglow style not restored");
  await invoke("prefs_update", { patch: { reducedMotion: false, afterglow: { style: "orbit" } } });
});

test("a V1 settings file is migrated: hiding no longer pauses", async () => {
  await stop();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(settingsFile, JSON.stringify({ version: 1, prefs: { theme: "light", youtubeMode: "browse", pauseVideoOnHide: true, youtubeVolume: 40 } }));
  await startVisible();
  const prefs = (await invoke("get_bootstrap")).prefs;
  assert(prefs.pauseVideoOnHide === false && prefs.youtubeVolume === 40, JSON.stringify(prefs));
});

test("corrupt settings don't stop the app from starting", async () => {
  await stop();
  writeFileSync(settingsFile, "{ not json");
  await startVisible();
  assert(existsSync(join(configDir, "settings.corrupt.json")), "corrupt file not kept aside");
  rmSync(join(configDir, "settings.corrupt.json"), { force: true });
});

// =============================================================== security boundary

test("the shell is limited to its own commands", async () => {
  assert((await invoke("get_bootstrap")).version, "bootstrap failed");
  const denied = await invoke("plugin:opener|open_url", { url: "https://example.com/" }).then(() => "allowed", () => "denied");
  assert(denied === "denied", "shell holds the opener plugin permission");
});

test("the player webview can't invoke any app or plugin command", async () => {
  const player = await playVideo();
  const attempt = (cmd) =>
    player.eval(`new Promise((done) => {
      const i = window.__TAURI_INTERNALS__;
      if (!i) return done("no-ipc");
      i.invoke(${JSON.stringify(cmd)}, {}).then(() => done("ALLOWED"), () => done("denied"));
      setTimeout(() => done("no-response"), 3000);
    })`);
  for (const cmd of ["get_bootstrap", "spotify_status", "app_quit", "audio_start", "plugin:event|listen"]) {
    assert((await attempt(cmd)) !== "ALLOWED", `player could call ${cmd}`);
  }
  const status = (body) => player.eval(`fetch('/event', { method: 'POST', body: ${JSON.stringify(body)} }).then(r => r.status)`);
  assert((await status('{"type":"invokeSomething"}')) === 400, "unknown event accepted");
  assert((await status(`{"type":"error","code":1,"pad":"${"x".repeat(4000)}"}`)) === 413, "oversized event accepted");
  assert(child.exitCode === null, "app_quit took effect");
  player.close();
});

// =============================================================== media lifecycle

test("LIFECYCLE: OS minimize doesn't stop or reload the video", async () => {
  const player = await connect(isPlayer("youtube"));
  const intact = await mark(player);
  const gained = await advancesBy(6, async () => {
    await win32("minimize", { ProcessId: pid });
    await sleep(8000);
    await win32("restore", { ProcessId: pid });
    await sleep(800);
  });
  await intact("after minimize");
  console.log(`      advanced ${gained.toFixed(1)} s across an 8 s minimize`);
  player.close();
});

test("LIFECYCLE: hiding doesn't stop the video by default", async () => {
  const player = await connect(isPlayer("youtube"));
  const intact = await mark(player);
  await advancesBy(5, async () => {
    await win32("hotkey");
    await waitFor(async () => !(await win()).visible, { what: "hidden" });
    await sleep(6000);
    await win32("hotkey");
    await waitFor(async () => (await win()).visible, { what: "shown" });
  });
  await intact("after hide");
  player.close();
});

test("LIFECYCLE: resizing with the mouse doesn't reload the video", async () => {
  const player = await connect(isPlayer("youtube"));
  const intact = await mark(player);
  const before = await win();
  const x = before.x + before.w - 2;
  const y = before.y + before.h - 2;
  // Inward, so the drag can't reach a screen edge and trigger Windows snapping.
  await win32("drag", { X: x, Y: y, ToX: x - 60, ToY: y - 90 });
  await waitFor(async () => (await win()).w !== before.w, { what: "resize", timeout: 5000 });
  await sleep(800);
  await win32("drag", { X: x - 60, Y: y - 90, ToX: x, ToY: y });
  await sleep(800);
  await intact("after resizing");
  await advancesBy(1, () => sleep(1500));
  player.close();
});

test("LIFECYCLE: mini and back keeps the same player, at 200x200 or larger", async () => {
  const player = await connect(isPlayer("youtube"));
  const intact = await mark(player);
  await click(shell, "Mini player");
  const scale = await shell.eval("devicePixelRatio");
  await waitFor(async () => Math.abs((await win()).w - 448 * scale) <= 2, { what: "video mini size" });
  await sleep(700);
  const [w, h] = await player.eval(`[innerWidth, innerHeight]`);
  assert(w >= 200 && h >= 200, `player viewport ${w}x${h}`);
  const [screen] = await win32("screens");
  const placed = await win();
  assert(placed.x + placed.w <= screen.work.x + screen.work.w, "mini window off screen");
  await shot("2-mini-video");
  await click(shell, "Expand");
  await sleep(700);
  await intact("after mini and expand");
  await advancesBy(1, () => sleep(1500));
  player.close();
});

test("LIFECYCLE: switching sections and opening settings keeps playing", async () => {
  const player = await connect(isPlayer("youtube"));
  const intact = await mark(player);
  await advancesBy(4, async () => {
    await nav("Music");
    await sleep(1500);
    await click(shell, "Settings");
    await sleep(1500);
    await click(shell, "Settings");
    await nav("Video");
    await sleep(1500);
  });
  await intact("after navigation");
  player.close();
});

test("LIFECYCLE: discover and watch views share one player", async () => {
  const player = await connect(isPlayer("youtube"));
  const intact = await mark(player);
  if (await exists('button[aria-label="Full screen"]')) await buttonByText("Discover");
  await waitFor(() => exists(VIDEO_INPUT), { what: "discover view" });
  await sleep(800);
  await shot("2-video-home-playing");
  const [, h] = await player.eval(`[innerWidth, innerHeight]`);
  assert(h >= 200, `discover card player is only ${h} high`);
  await shell.eval(`document.querySelector('button.min-w-0.flex-1.text-left').click()`);
  await waitFor(() => exists('button[aria-label="Full screen"]'), { what: "watch view" });
  await intact("after discover and watch");
  player.close();
});

test("LIFECYCLE: full screen fills the monitor and exits without reloading", async () => {
  const player = await connect(isPlayer("youtube"));
  const intact = await mark(player);
  const before = await win();
  await click(shell, "Full screen");
  const [screen] = await win32("screens");
  await waitFor(async () => {
    const w = await win();
    return w.w === screen.bounds.w && w.h === screen.bounds.h;
  }, { what: "fullscreen size" });
  await sleep(800);
  await shot("2-fullscreen");
  await click(shell, "Exit full screen (Esc)");
  let last;
  await waitFor(async () => {
    last = await win();
    return last.w === before.w && last.h === before.h && last.x === before.x;
  }, { what: "floating rect back", timeout: 6000 }).catch(() => {
    throw new Error(`floating rect not restored: before ${JSON.stringify(before)} after ${JSON.stringify(last)}`);
  });
  await intact("after full screen");
  player.close();
});

test("LIFECYCLE: a paused video survives being left for over a minute", async () => {
  const player = await connect(isPlayer("youtube"));
  const intact = await mark(player);
  await click(shell, "Pause");
  await nav("Music");
  await sleep(65000);
  await nav("Video");
  await intact("after 65 s on another section");
  await click(shell, "Play");
  await advancesBy(1, () => sleep(1500));
  player.close();
});

test("LIFECYCLE: with the preference on, hiding pauses and showing resumes", async () => {
  await invoke("prefs_update", { patch: { pauseVideoOnHide: true } });
  await win32("hotkey");
  await waitFor(async () => !(await win()).visible, { what: "hidden" });
  await sleep(2000);
  const a = await seekValue();
  await sleep(2500);
  assert(Math.abs((await seekValue()) - a) < 0.6, "kept playing while hidden with pause on");
  await win32("hotkey");
  await waitFor(async () => (await win()).visible, { what: "shown" });
  await advancesBy(1, () => sleep(1500));
  await invoke("prefs_update", { patch: { pauseVideoOnHide: false } });
});

// =============================================================== video

test("pause, play, seek and volume reach the real player", async () => {
  await click(shell, "Pause");
  await waitFor(() => exists('button[aria-label="Play"]'), { what: "paused" });
  const a = await seekValue();
  await sleep(2000);
  assert(Math.abs((await seekValue()) - a) < 0.6, "moved while paused");
  await click(shell, "Play");
  const player = await connect(isPlayer("youtube"));
  await player.eval(`window.__sideplay.command({ type: "seek", seconds: 200 })`);
  await waitFor(async () => (await seekValue()) > 195, { what: "seek" });
  await shell.eval(`(() => { const i = document.querySelector('input[aria-label="Volume"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "33"); i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await sleep(1500);
  assert(Math.round(await shell.eval(`Number(document.querySelector('input[aria-label="Volume"]').value)`)) === 33, "volume");
  await shot("2-video-watch");
  player.close();
});

test("the queue plays the next video when one ends", async () => {
  await invoke("prefs_update", { patch: { videoQueue: [SECOND_VIDEO] } });
  // The shell's own copy of the queue updates when it next writes; reload it.
  await shell.eval(`window.__TAURI_INTERNALS__.invoke("get_bootstrap")`);
  await restart();
  await playVideo();
  await waitFor(() => exists('button[aria-label="Next"]:not([disabled])'), { what: "next enabled by the queue" });
  const player = await connect(isPlayer("youtube"));
  const duration = await shell.eval(`Number(document.querySelector('input[aria-label="Seek"]').max)`);
  await player.eval(`window.__sideplay.command({ type: "seek", seconds: ${duration - 2} })`);
  await waitText("Sintel", 25000);
  await sleep(1000);
  const prefs = (await invoke("get_bootstrap")).prefs;
  assert(prefs.videoQueue.length === 0, "played item still in the queue");
  assert(prefs.videoHistory[0]?.id === "eRsGyueVLvQ" && prefs.videoHistory.some((v) => v.id === "aqz-KE-bpKQ"), JSON.stringify(prefs.videoHistory.map((v) => v.id)));
  player.close();
});

test("history cards add to the queue and play", async () => {
  await buttonByText("Discover");
  await waitFor(() => exists('button[aria-label^="Add Big Buck Bunny"]'), { what: "history card" });
  await shell.eval(`document.querySelector('button[aria-label^="Add Big Buck Bunny"]').click()`);
  await waitFor(async () => (await invoke("get_bootstrap")).prefs.videoQueue.length === 1, { what: "queued" });
  await click(shell, "Remove from queue");
  await waitFor(async () => (await invoke("get_bootstrap")).prefs.videoQueue.length === 0, { what: "dequeued" });
  await shell.eval(`document.querySelector('button[aria-label^="Play Big Buck Bunny"]').click()`);
  await waitFor(() => exists('button[aria-label="Full screen"]'), { what: "watch view" });
  await waitText("Big Buck Bunny");
});

test("search is offered honestly, with or without an API key", async () => {
  await buttonByText("Discover");
  // The user's own key lives in Credential Manager and can't be read back to restore,
  // so the test checks whichever case this machine is in rather than removing it.
  if ((await invoke("get_bootstrap")).youtubeApiKey) {
    const placeholder = await shell.eval(`document.querySelector(${JSON.stringify(VIDEO_INPUT)}).placeholder`);
    assert(placeholder.startsWith("Search YouTube"), placeholder);
    const results = await invoke("youtube_search", { query: "Big Buck Bunny" });
    assert(Array.isArray(results) && results.length > 0 && results.every((r) => r.id.length === 11), "real search results");
    await shot("2-video-home");
    return;
  }
  await waitText("Search inside SIDEPLAY");
  const placeholder = await shell.eval(`document.querySelector(${JSON.stringify(VIDEO_INPUT)}).placeholder`);
  assert(placeholder.includes("search in your browser"), placeholder);
  const failure = await invoke("youtube_search", { query: "test" }).catch((e) => e);
  assert(failure.code === "youtube_no_key", JSON.stringify(failure));
  await shot("2-video-home");
});

test("an invalid link gives a clear error and keeps the current video", async () => {
  await fill(shell, VIDEO_INPUT, "https://evil.example/watch?v=dQw4w9WgXcQ", true);
  await waitText("doesn't look like a YouTube");
  assert((await targets()).some(isPlayer("youtube")), "current player was closed");
});

test("an unavailable video shows a specific error", async () => {
  await fill(shell, VIDEO_INPUT, MISSING_VIDEO, true);
  await waitFor(async () => /can't play here/.test(await text()), { what: "unavailable message", timeout: 25000 });
});

test("a playlist link plays with playlist navigation", async () => {
  if (await exists('button[aria-label="Full screen"]')) await buttonByText("Discover");
  await fill(shell, VIDEO_INPUT, "https://www.youtube.com/playlist?list=PLOU2XLYxmsIIwGK7v7jg3gQvIAWJzdat_", true);
  await waitFor(() => exists('button[aria-label="Next"]:not([disabled])'), { what: "playlist controls", timeout: 30000 });
});

test("being offline shows an error, and retry recovers", async () => {
  await playVideo();
  const player = await connect(isPlayer("youtube"));
  await player.send("Network.enable");
  await player.send("Network.setCacheDisabled", { cacheDisabled: true });
  await player.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await player.send("Page.reload").catch(() => {});
  await waitText("Couldn't reach YouTube", 15000);
  player.close();
  await click(shell, "Retry");
  await waitFor(async () => (await seekValue()) > 0.5, { timeout: 30000, what: "playback after retry" });
});

test("closing the player frees its webview", async () => {
  await click(shell, "Close player");
  await waitFor(async () => !(await targets()).some(isPlayer("youtube")), { what: "player closed" });
  assert(child.exitCode === null, "app exited");
});

// =============================================================== music

async function musicMode(label) {
  await nav("Music");
  await waitFor(() => exists('[aria-label="Spotify mode"]'), { what: "music view" });
  await radio(label);
  await sleep(250);
}

test("account mode without a Client ID explains setup and Premium", async () => {
  await musicMode("My Spotify");
  await waitText("127.0.0.1:47823/callback");
  await waitText("Premium");
  assert(!(await invoke("spotify_status")).connected, "reported connected without a Client ID");
  await shot("2-music-setup");
});

test("Spotify calls report missing setup instead of inventing data", async () => {
  const failure = await invoke("spotify_playback").catch((e) => e);
  assert(["spotify_not_configured", "spotify_not_connected"].includes(failure.code), JSON.stringify(failure));
  const bad = await invoke("spotify_set_client_id", { clientId: "not-a-client-id" }).catch((e) => e);
  assert(bad.code === "spotify_invalid_client", JSON.stringify(bad));
});

test("OAuth: a forged redirect is rejected, cancel frees the port", async () => {
  // A made-up Client ID has no stored login, so this can't touch a real one.
  await invoke("spotify_set_client_id", { clientId: "0123456789abcdef0123456789abcdef" });
  await shell.eval(`(() => { window.__connect = window.__TAURI_INTERNALS__.invoke("spotify_connect").then(() => "connected", (e) => e); })()`);
  await sleep(1200);
  const response = await fetch("http://127.0.0.1:47823/callback?code=forged&state=forged");
  assert(response.status === 400, `listener answered ${response.status}`);
  assert((await shell.eval(`window.__connect`)).code === "spotify_state_mismatch", "forged state accepted");
  await shell.eval(`(() => { window.__connect = window.__TAURI_INTERNALS__.invoke("spotify_connect").then(() => "connected", (e) => e); })()`);
  await sleep(1000);
  await invoke("spotify_cancel_connect");
  assert((await shell.eval(`window.__connect`)).code === "spotify_cancelled", "cancel");
  await fetch("http://127.0.0.1:47823/callback").then(() => assert(false, "port still open"), () => {});
  await invoke("spotify_set_client_id", { clientId: null });
});

test("an invalid Spotify link gives a clear error", async () => {
  await musicMode("Embedded player");
  await fill(shell, SPOTIFY_INPUT, "https://evil.example/track/4uLU6hMCjMI75M1A2tKUQC", true);
  await waitText("doesn't look like a Spotify");
});

test("the Spotify embed loads through the official API and reports playback", async () => {
  await fill(shell, SPOTIFY_INPUT, TRACK, true);
  const player = await connect(isPlayer("spotify"));
  await waitFor(() => player.eval(`!!document.querySelector('iframe[src*="open.spotify.com/embed"]')`), { what: "embed iframe", timeout: 20000 });
  await sleep(3000);
  await player.eval(`window.__sideplay.command({ type: "play" })`);
  await click(shell, "Mini player");
  await waitFor(() => exists('button[aria-label="Pause"]'), { what: "embed reports playing", timeout: 20000 });
  await sleep(800);
  await shot("2-mini-spotify");
  await click(shell, "Pause");
  await waitFor(() => exists('button[aria-label="Play"]'), { what: "embed reports paused", timeout: 8000 });
  await click(shell, "Expand");
  await sleep(1200);
  await shot("2-music-embed");
  player.close();
});

test("Spotify embed audio isn't paused by hiding", async () => {
  const player = await connect(isPlayer("spotify"));
  await player.eval(`window.__sideplay.command({ type: "play" })`);
  await sleep(1500);
  await win32("hotkey");
  await waitFor(async () => !(await win()).visible, { what: "hidden" });
  await sleep(5000);
  await win32("hotkey");
  await waitFor(async () => (await win()).visible, { what: "shown" });
  await click(shell, "Mini player");
  await waitFor(() => exists('button[aria-label="Pause"]'), { what: "still playing", timeout: 5000 });
  await click(shell, "Pause");
  await click(shell, "Expand");
  await sleep(500);
  player.close();
});

for (const [entity, url] of [
  ["album", "https://open.spotify.com/album/4aawyAB9vmqN3uQ7FjRGTy"],
  ["playlist", "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"],
  ["podcast", "https://open.spotify.com/show/2MAi0BvDc6GTFvKFPXnkCL"],
]) {
  test(`a Spotify ${entity} embed loads`, async () => {
    await musicMode("Embedded player");
    await fill(shell, SPOTIFY_INPUT, url, true);
    const player = await connect(isPlayer("spotify"));
    await waitFor(() => player.eval(`!!document.querySelector('iframe')`), { what: "embed iframe", timeout: 15000 });
    await sleep(1500);
    assert(!(await text()).includes("Couldn't reach"), "embed error");
    player.close();
  });
}

test("one player at a time: starting video pauses the Spotify embed", async () => {
  await musicMode("Embedded player");
  await fill(shell, SPOTIFY_INPUT, TRACK, true);
  const spotify = await connect(isPlayer("spotify"));
  await sleep(3000);
  await spotify.eval(`window.__sideplay.command({ type: "play" })`);
  await sleep(2500);
  await playVideo();
  await sleep(1500);
  await musicMode("Embedded player");
  await click(shell, "Mini player");
  await waitFor(() => exists('button[aria-label="Play"]'), { what: "Spotify paused", timeout: 8000 });
  await click(shell, "Expand");
  await sleep(500);
  spotify.close();
});

// =============================================================== AFTERGLOW

test("AFTERGLOW covers the monitor, on top, focused, and streams audio analysis", async () => {
  await nav("Video");
  await click(shell, "AFTERGLOW");
  const overlay = await connect(isOverlay, 15000);
  const w = await waitFor(async () => {
    const o = await overlayWin();
    return o.visible ? o : null;
  }, { what: "overlay visible" });
  const [screen] = await win32("screens");
  assert(w.x === screen.bounds.x && w.w === screen.bounds.w && w.h === screen.bounds.h && w.topmost && w.foreground, JSON.stringify(w));
  await waitFor(() => overlay.eval(`(window.__afterglow?.frameCount.current ?? 0) > 60`), { what: "audio frames", timeout: 8000 });
  await waitFor(() => overlay.eval(`document.body.innerText.includes("Listening to system audio")`), { what: "capture indicator" });
  await sleep(1800);
  await win32("fullscreen-shot", { Path: join(artifacts, "2-afterglow.png") });
  overlay.close();
});

test("AFTERGLOW shows what's playing and controls it", async () => {
  const overlay = await connect(isOverlay);
  await waitFor(() => overlay.eval(`document.body.innerText.includes("Big Buck Bunny")`), { what: "now playing in overlay", timeout: 8000 });
  await overlay.eval(`document.querySelector('button[aria-label="Pause"]').click()`);
  await waitFor(() => overlay.eval(`!!document.querySelector('button[aria-label="Play"]')`), { what: "paused from the overlay", timeout: 8000 });
  await overlay.eval(`document.querySelector('button[aria-label="Play"]').click()`);
  await waitFor(() => overlay.eval(`!!document.querySelector('button[aria-label="Pause"]')`), { what: "playing from the overlay", timeout: 8000 });
  overlay.close();
});

test("AFTERGLOW: all four styles render, keys 1 to 4 switch them", async () => {
  for (const [key, style] of [[0x32, "pulse"], [0x33, "particle"], [0x34, "flux"], [0x31, "orbit"]]) {
    await win32("key", { X: key });
    await waitFor(async () => (await invoke("get_bootstrap")).prefs.afterglow.style === style, { what: `style ${style}` });
    await sleep(1500);
    await win32("fullscreen-shot", { Path: join(artifacts, `2-afterglow-${style}.png`) });
  }
  assert(child.exitCode === null, "crashed while switching styles");
});

test("AFTERGLOW can't reach shell-only commands", async () => {
  const overlay = await connect(isOverlay);
  const attempt = (cmd) => overlay.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, {}).then(() => "ALLOWED", () => "denied")`);
  for (const cmd of ["window_hide", "surface_close", "spotify_status", "youtube_search", "clear_web_data"]) {
    assert((await attempt(cmd)) === "denied", `overlay could call ${cmd}`);
  }
  assert((await attempt("get_bootstrap")) === "ALLOWED", "overlay can't read its settings");
  overlay.close();
});

test("Esc leaves AFTERGLOW and stops capture; playback continues", async () => {
  await win32("key", { X: 0x1b });
  await waitFor(async () => !(await overlayWin()).found, { what: "overlay closed", timeout: 5000 });
  await sleep(500);
  assert(!(await invoke("audio_status")).running, "capture still running");
  await advancesBy(1, () => sleep(1500));
});

test("the global shortcut also gets out of AFTERGLOW", async () => {
  await click(shell, "AFTERGLOW");
  await waitFor(async () => (await overlayWin()).visible, { what: "overlay", timeout: 10000 });
  await sleep(1500);
  await win32("hotkey");
  await waitFor(async () => !(await overlayWin()).found, { what: "overlay closed by shortcut", timeout: 5000 });
  assert((await win()).visible, "main window not shown");
});

// =============================================================== dock

async function dockedCollapsed(edge = "right") {
  await win32("move", { X: 200, Y: 300 });
  await invoke("window_dock", { edge });
  await invoke("window_dock_set_pinned", { pinned: false });
  await invoke("window_dock_collapse");
  await waitFor(async () => {
    const w = await win();
    return Math.min(w.w, w.h) < 40;
  }, { what: "collapsed handle" });
  await sleep(500);
}

test("docking to each edge stays in the work area, clear of the taskbar", async () => {
  const [{ work }] = await win32("screens");
  for (const edge of ["right", "left", "top", "bottom"]) {
    await invoke("window_dock", { edge });
    await sleep(500);
    const w = await win();
    assert(w.x >= work.x && w.y >= work.y && w.x + w.w <= work.x + work.w && w.y + w.h <= work.y + work.h, `${edge}: ${JSON.stringify(w)}`);
    if (edge === "right") assert(w.x + w.w === work.x + work.w, "not flush right");
    if (edge === "bottom") assert(w.y + w.h === work.y + work.h, "not flush with the taskbar");
    assert(w.topmost, `${edge}: not topmost`);
  }
  await dockedCollapsed();
  await shot("2-dock-handle");
});

test("a real click opens the dock; it stays while focused, collapses after", async () => {
  await invoke("prefs_update", { patch: { dockExpandOnHover: false } });
  await dockedCollapsed();
  const h = await win();
  await win32("click", { X: h.x + Math.round(h.w / 2), Y: h.y + 20 });
  await waitFor(async () => (await win()).w > 100, { what: "expanded" });
  await sleep(400);
  await shot("2-dock-expanded");
  await win32("move", { X: 200, Y: 300 });
  await sleep(1800);
  assert((await win()).w > 100, "collapsed while focused");
  await win32("blur");
  await waitFor(async () => (await win()).w < 40, { what: "collapse after focus left", timeout: 8000 });
});

test("hover opens the dock without taking focus, and leaving collapses it", async () => {
  await invoke("prefs_update", { patch: { dockExpandOnHover: true } });
  await dockedCollapsed();
  const h = await win();
  await win32("move", { X: h.x + Math.round(h.w / 2), Y: h.y + 20 });
  await waitFor(async () => (await win()).w > 100, { what: "hover expand", timeout: 4000 });
  assert(!(await win()).foreground, "hover took focus");
  await win32("move", { X: 200, Y: 300 });
  await waitFor(async () => (await win()).w < 40, { what: "collapse on leave", timeout: 5000 });
});

test("a real drag of the handle snaps it to another edge, and it persists", async () => {
  await invoke("prefs_update", { patch: { dockExpandOnHover: false } });
  await dockedCollapsed();
  const h = await win();
  const [{ work }] = await win32("screens");
  await win32("drag", { X: h.x + Math.round(h.w / 2), Y: h.y + h.h - 8, ToX: work.x + 80, ToY: h.y + h.h - 8 });
  await waitFor(async () => (await win()).x === work.x, { what: "snap left", timeout: 5000 });
  await restart();
  const state = (await invoke("get_bootstrap")).window;
  assert(state.layout === "docked" && state.dockEdge === "left", JSON.stringify(state));
  await invoke("window_undock");
  await waitFor(async () => (await win()).w > 200, { what: "undocked" });
});

// =============================================================== runner

async function main() {
  if (existsSync(settingsBackup)) rmSync(settingsBackup);
  if (existsSync(settingsFile)) renameSync(settingsFile, settingsBackup);
  try {
    await startVisible();
    for (const { name, fn } of tests) {
      if (only && !only.split("|").some((part) => name.includes(part))) continue;
      const started = Date.now();
      try {
        await fn();
        results.push({ name, ok: true, ms: Date.now() - started });
        console.log(`  ok    ${name}`);
      } catch (e) {
        results.push({ name, ok: false, error: e.message, ms: Date.now() - started });
        console.log(`  FAIL  ${name}\n        ${e.message}`);
        await shot(`fail-${results.length}`);
        await freshState().catch((err) => console.log(`        restart failed: ${err.message}`));
      }
    }
  } finally {
    await stop().catch(() => {});
    rmSync(settingsFile, { force: true });
    if (existsSync(settingsBackup)) renameSync(settingsBackup, settingsFile);
  }
  const failed = results.filter((r) => !r.ok);
  writeFileSync(join(artifacts, "e2e-results.json"), JSON.stringify(results, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

await main();
