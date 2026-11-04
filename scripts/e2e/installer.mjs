// Installs the NSIS package silently for the current user, launches the installed
// copy, then uninstalls it and checks that it's gone.
//
//   node scripts/e2e/installer.mjs
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { connect, isShell, launch, root, sleep, waitFor, win32 } from "./lib.mjs";

const run = promisify(execFile);
const setup = join(root, "src-tauri/target/release/bundle/nsis/SIDEPLAY_0.1.0_x64-setup.exe");
const dir = join(process.env.LOCALAPPDATA, "SIDEPLAY");
const exe = join(dir, "sideplay.exe");
const uninstaller = join(dir, "uninstall.exe");

await run(setup, ["/S"]);
await waitFor(() => existsSync(exe) && existsSync(uninstaller), { what: "installed files", timeout: 30000 });
console.log("ok    installed to", dir);

const child = launch(exe);
try {
  const shell = await connect(isShell, 30000);
  await waitFor(async () => (await win32("window", { ProcessId: child.pid })).visible, { what: "installed app window" });
  const boot = await shell.eval(`window.__TAURI_INTERNALS__.invoke("get_bootstrap")`);
  console.log("ok    installed app runs, version", boot.version);
} finally {
  child.kill();
  await sleep(2000);
}

await run(uninstaller, ["/S"]);
await waitFor(() => !existsSync(exe), { what: "uninstall", timeout: 30000 });
console.log("ok    uninstalled");
