// Checks that AFTERGLOW's analysis follows real audio: energy while a video plays,
// silence when it's paused. Unlike the other tests this is NOT muted, because muting
// removes the sound that loopback capture listens to. It plays briefly at 15% volume.
//
//   node scripts/e2e/audio.mjs [exe]
import { spawn } from "node:child_process";
import { join } from "node:path";
import { click, connect, fill, isPlayer, isShell, PORT, root, sleep, targets, waitFor, win32 } from "./lib.mjs";

const exe = process.argv[2] ?? join(root, "src-tauri/target/debug/sideplay.exe");
const child = spawn(exe, [], {
  stdio: "ignore",
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT} --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required`,
  },
});
const pid = child.pid;
const results = [];
const check = (name, ok, detail) => {
  results.push(ok);
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const isOverlay = (t) => t.type === "page" && t.url.startsWith("https://tauri.localhost") && t.title.includes("AFTERGLOW");

/** Averages analysis frames over a window, from inside the overlay. */
const sample = (overlay, ms) =>
  overlay.eval(`new Promise((done) => {
    const a = window.__afterglow; const start = a.frameCount.current; const seen = [];
    const timer = setInterval(() => { const f = a.frame.current; if (f) seen.push(f); }, 33);
    setTimeout(() => {
      clearInterval(timer);
      const avg = (k) => seen.reduce((s, f) => s + f[k], 0) / Math.max(1, seen.length);
      const bandVar = seen.length ? Math.max(...seen.map((f) => Math.max(...f.bands))) : 0;
      done({ frames: a.frameCount.current - start, active: seen.filter((f) => f.active).length / Math.max(1, seen.length),
             bass: avg("bass"), level: avg("level"), kicks: seen.filter((f) => f.kick === 1).length, peakBand: bandVar });
    }, ${ms});
  })`);

try {
  const shell = await connect(isShell, 30000);
  await sleep(1500);
  await shell.eval(`window.__TAURI_INTERNALS__.invoke("window_undock")`).catch(() => {});
  await shell.eval(`window.__TAURI_INTERNALS__.invoke("prefs_update", { patch: { youtubeVolume: 15, afterglow: { captureEnabled: true } } })`);
  await shell.eval(`[...document.querySelectorAll('nav[aria-label="Sections"] button')].find(b => b.textContent.trim() === "Video").click()`);
  await sleep(800);
  await fill(shell, 'input[aria-label^="Paste a YouTube"], input[aria-label^="Search YouTube"]', "https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=60", true);
  const player = await connect(isPlayer("youtube"));
  await waitFor(() => shell.eval(`!!document.querySelector('button[aria-label="Pause"]')`), { what: "video playing", timeout: 30000 });
  await sleep(1500);

  await click(shell, "AFTERGLOW");
  const overlay = await connect(isOverlay, 15000);
  const window = await waitFor(async () => {
    const w = await win32("overlay", { ProcessId: pid });
    return w.visible ? w : null;
  }, { what: "overlay visible" });
  const screen = (await win32("screens"))[0].bounds;
  check("overlay covers the whole monitor, on top", window.w === screen.w && window.h === screen.h && window.topmost, JSON.stringify(window));
  await waitFor(() => overlay.eval(`!!window.__afterglow && window.__afterglow.frameCount.current > 10`), { what: "audio frames", timeout: 8000 });

  const playing = await sample(overlay, 3000);
  check("frames stream at about 60 per second", playing.frames > 120, `${playing.frames} in 3 s`);
  check("audio is detected while the video plays", playing.active > 0.8 && playing.level > 0.1, JSON.stringify(playing));

  await player.eval(`window.__sideplay.command({ type: "pause" })`);
  await sleep(1200);
  const paused = await sample(overlay, 2500);
  check("analysis falls silent when the video is paused", paused.active < 0.2 && paused.level < 0.05, JSON.stringify(paused));

  await player.eval(`window.__sideplay.command({ type: "play" })`);
  await sleep(1500);
  const resumed = await sample(overlay, 2500);
  check("analysis returns when playback resumes", resumed.active > 0.8 && resumed.level > 0.1, JSON.stringify(resumed));

  for (const style of ["pulse", "particle", "flux", "orbit"]) {
    await overlay.eval(`[...document.querySelectorAll('[role=radio]')].find(b => b.textContent === "${style[0].toUpperCase() + style.slice(1)}")?.click()`);
    await sleep(1800);
    await win32("fullscreen-shot", { Path: join(root, `test-artifacts/afterglow-${style}.png`) });
  }

  await win32("key", { X: 0x1b });
  await waitFor(async () => !(await win32("overlay", { ProcessId: pid })).found, { what: "Esc to close the overlay", timeout: 5000 }).then(
    () => check("Esc leaves AFTERGLOW", true),
    (e) => check("Esc leaves AFTERGLOW", false, e.message),
  );
  const status = await shell.eval(`window.__TAURI_INTERNALS__.invoke("audio_status")`);
  await sleep(800);
  const after = await shell.eval(`window.__TAURI_INTERNALS__.invoke("audio_status")`);
  check("capture stops when AFTERGLOW closes", !after.running, JSON.stringify({ status, after }));
  check("the video kept playing throughout", await shell.eval(`!!document.querySelector('button[aria-label="Pause"]')`));
  void targets;
} catch (e) {
  console.error("AUDIO TEST FAILED", e);
  results.push(false);
} finally {
  child.kill();
}
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
