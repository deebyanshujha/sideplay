// A quick look at the running app: launches it, opens a video, prints what happened.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { artifacts, connect, fill, isPlayer, isShell, launch, root, sleep, targets, waitFor, win32 } from "./lib.mjs";

mkdirSync(artifacts, { recursive: true });
const exe = process.argv[2] ?? join(root, "src-tauri/target/debug/sideplay.exe");
const child = launch(exe);
const pid = child.pid;
try {
  const shell = await connect(isShell);
  await waitFor(async () => (await win32("window", { ProcessId: pid })).visible, { what: "visible window" });
  console.log("window", JSON.stringify(await win32("window", { ProcessId: pid })));
  await sleep(800);
  await win32("screenshot", { ProcessId: pid, Path: join(artifacts, "probe-1-launch.png") });

  await fill(shell, 'input[aria-label^="Paste a YouTube"]', "https://www.youtube.com/watch?v=aqz-KE-bpKQ", true);
  const player = await connect(isPlayer("youtube"));
  await sleep(9000);
  console.log("targets:", (await targets()).map((t) => `${t.type} ${t.url.slice(0, 100)}`));
  console.log(
    "player iframe:",
    await player.eval(`(() => { const f = document.querySelector('iframe'); return f ? { src: f.src.slice(0, 140), w: f.clientWidth, h: f.clientHeight } : null })()`),
  );
  console.log("shell text:", await shell.eval(`document.body.innerText`));
  await win32("screenshot", { ProcessId: pid, Path: join(artifacts, "probe-2-youtube.png") });
} catch (e) {
  console.error("PROBE FAILED", e);
} finally {
  child.kill();
}
