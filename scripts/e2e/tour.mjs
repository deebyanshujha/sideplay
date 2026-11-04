// Screenshots of every major view of the running app, for visual review.
//   node scripts/e2e/tour.mjs [exe]
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { artifacts, click, connect, fill, isPlayer, isShell, launch, root, sleep, waitFor, win32 } from "./lib.mjs";

const exe = process.argv[2] ?? join(root, "src-tauri/target/debug/sideplay.exe");
mkdirSync(artifacts, { recursive: true });
const child = launch(exe);
const pid = child.pid;
const shot = (name) => win32("screenshot", { ProcessId: pid, Path: join(artifacts, `tour-${name}.png`) });
const invoke = (shell, cmd, args = {}) => shell.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
const nav = (shell, name) => shell.eval(`[...document.querySelectorAll('nav[aria-label="Sections"] button')].find(b => b.textContent.trim().toLowerCase() === ${JSON.stringify(name)}).click()`);

try {
  const shell = await connect(isShell, 30000);
  await waitFor(async () => (await win32("window", { ProcessId: pid })).visible, { what: "window" });
  await invoke(shell, "window_undock").catch(() => {});
  await sleep(1500);

  await nav(shell, "music");
  await sleep(3500);
  await shot("music");

  await nav(shell, "video");
  await sleep(1200);
  await shot("video-home-empty");
  await fill(shell, 'input[aria-label^="Search YouTube"], input[aria-label^="Paste a YouTube"]', "https://www.youtube.com/watch?v=aqz-KE-bpKQ", true);
  await connect(isPlayer("youtube"));
  await sleep(7000);
  await shot("video-watch");
  await shell.eval(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Discover')).click()`);
  await sleep(1500);
  await shot("video-home-playing");

  await click(shell, "Settings");
  await sleep(1000);
  await shot("settings");
  await click(shell, "Settings");
  await sleep(500);

  await click(shell, "Mini player");
  await sleep(1500);
  await shot("mini-video");
  await click(shell, "Expand");
  await sleep(1000);

  await click(shell, "AFTERGLOW");
  const overlay = await connect((t) => t.type === "page" && t.url.startsWith("https://tauri.localhost") && t.title.includes("AFTERGLOW"), 15000).catch(async () => {
    // Title may not be set on the page; match the second shell-origin page.
    return null;
  });
  await sleep(3500);
  await win32("screenshot", { ProcessId: pid, Path: join(artifacts, "tour-afterglow-window.png") }).catch(() => {});
  console.log("overlay connected:", !!overlay);
} catch (e) {
  console.error("TOUR FAILED", e);
} finally {
  child.kill();
}
process.exit(0);
