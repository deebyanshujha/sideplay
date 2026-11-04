// Measures the real process tree (the app plus its WebView2 processes) in each state
// and prints a Markdown table. Results depend on the machine, WebView2 version and
// network, and on which video and ad YouTube serves.
//
//   node scripts/perf/measure.mjs [path-to-release-exe]
//
// Audio is muted through a browser flag, so AFTERGLOW's capture hears silence. Its
// CPU figures are for capture and rendering with no sound, and real audio adds a
// little analysis work. Your settings are moved aside and restored.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { artifacts, click, connect, fill, isPlayer, isShell, launch, root, sleep, targets, waitFor, win32 } from "../e2e/lib.mjs";

const exe = process.argv[2] ?? join(root, "src-tauri/target/release/sideplay.exe");
const configDir = join(process.env.APPDATA, "com.sideplay.desktop");
const settingsFile = join(configDir, "settings.json");
const backup = join(configDir, "settings.perf-backup.json");
const SETTLE_MS = 10000;
const SAMPLE_MS = 15000;

mkdirSync(artifacts, { recursive: true });
if (existsSync(settingsFile)) renameSync(settingsFile, backup);

const started = Date.now();
const child = launch(exe);
const pid = child.pid;
const rows = [];

/** Lets the state settle, then averages CPU across a sampling window. */
async function sample(state, note = "") {
  await sleep(SETTLE_MS);
  const a = await win32("memory", { ProcessId: pid });
  const t0 = Date.now();
  await sleep(SAMPLE_MS);
  const b = await win32("memory", { ProcessId: pid });
  const seconds = (Date.now() - t0) / 1000;
  const cpu = ((b.cpuSeconds - a.cpuSeconds) / seconds / b.logicalCpus) * 100;
  const row = { state, processes: b.processes, privateMB: b.privateMB, workingSetMB: b.workingSetMB, appMB: b.appWorkingSetMB, cpu: Number(cpu.toFixed(2)), note };
  rows.push(row);
  console.log(JSON.stringify(row));
}

const nav = (shell, name) => shell.eval(`[...document.querySelectorAll('nav[aria-label="Sections"] button')].find(b => b.textContent.trim() === ${JSON.stringify(name)}).click()`);
const radio = (shell, label) => shell.eval(`[...document.querySelectorAll('[role=radio]')].find(b => b.textContent === ${JSON.stringify(label)}).click()`);
const invoke = (shell, cmd, args = {}) => shell.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);

try {
  const shell = await connect(isShell, 30000);
  await waitFor(async () => (await win32("window", { ProcessId: pid })).visible, { what: "window" });
  const startupMs = Date.now() - started;
  const w = () => win32("window", { ProcessId: pid });

  await sample("Idle, floating, nothing loaded", `first window after ${startupMs} ms, including the test harness`);

  await win32("hotkey");
  await waitFor(async () => !(await w()).visible, { what: "hidden" });
  await sample("Idle, hidden");
  await win32("hotkey");
  await waitFor(async () => (await w()).visible, { what: "shown" });

  await nav(shell, "Video");
  await sleep(500);
  await fill(shell, 'input[aria-label^="Paste a YouTube"], input[aria-label^="Search YouTube"]', "https://www.youtube.com/watch?v=aqz-KE-bpKQ", true);
  await connect(isPlayer("youtube"));
  await waitFor(() => shell.eval(`Number(document.querySelector('input[aria-label="Seek"]')?.value ?? 0) > 0.5`), { timeout: 40000, what: "video to play" });
  await sample("YouTube playing, floating");

  await click(shell, "Mini player");
  await sample("YouTube playing, mini");
  await click(shell, "Expand");

  await win32("hotkey");
  await waitFor(async () => !(await w()).visible, { what: "hidden" });
  await sample("YouTube playing, window hidden", "keeps playing by default in 2.0");
  await win32("hotkey");
  await waitFor(async () => (await w()).visible, { what: "shown" });

  await click(shell, "AFTERGLOW");
  await sleep(2000);
  await sample("AFTERGLOW (Orbit) over YouTube, capture on", "muted run: capture hears silence");
  for (const style of ["pulse", "particle", "flux"]) {
    await invoke(shell, "prefs_update", { patch: { afterglow: { style } } });
    // The overlay reads its own copy of the settings, so switch with its key instead.
    await win32("key", { X: { pulse: 0x32, particle: 0x33, flux: 0x34 }[style] });
    await sample(`AFTERGLOW (${style[0].toUpperCase() + style.slice(1)}) over YouTube`);
  }
  await win32("key", { X: 0x31 });
  await invoke(shell, "prefs_update", { patch: { afterglow: { captureEnabled: false } } });
  await win32("key", { X: 0x1b });
  await sleep(1500);
  await click(shell, "AFTERGLOW");
  await sleep(2000);
  await sample("AFTERGLOW (Orbit), capture off");
  await win32("key", { X: 0x1b });
  await sleep(1500);
  await sample("After leaving AFTERGLOW, video still playing", "overlay window closed");

  await click(shell, "Close player");
  await waitFor(async () => !(await targets()).some(isPlayer("youtube")), { what: "player closed" });
  await sample("After closing the video");

  await nav(shell, "Music");
  await sleep(400);
  await radio(shell, "Embedded player");
  await fill(shell, 'input[aria-label^="Paste a Spotify"]', "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC", true);
  const spotify = await connect(isPlayer("spotify"));
  await waitFor(() => spotify.eval(`!!document.querySelector('iframe')`), { timeout: 20000, what: "embed" });
  await sleep(3000);
  await spotify.eval(`window.__sideplay.command({ type: "play" })`);
  await sample("Spotify embed playing", "signed out: a ~30 s preview, which may end during sampling");

  const lines = [
    "| State | Processes | Private (MB) | Working set (MB) | App process (MB) | CPU (% of all cores) | Note |",
    "| --- | --: | --: | --: | --: | --: | --- |",
    ...rows.map((r) => `| ${r.state} | ${r.processes} | ${r.privateMB} | ${r.workingSetMB} | ${r.appMB} | ${r.cpu} | ${r.note} |`),
  ];
  writeFileSync(join(artifacts, "perf.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
} catch (e) {
  console.error("MEASUREMENT FAILED", e);
  process.exitCode = 1;
} finally {
  child.kill();
  await sleep(1500);
  rmSync(settingsFile, { force: true });
  if (existsSync(backup)) renameSync(backup, settingsFile);
}
process.exit();
