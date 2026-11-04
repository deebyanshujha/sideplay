// Drives the real SIDEPLAY executable. WebView2 pages are reached over the Chrome
// DevTools Protocol, which is enabled only through an environment variable set here.
import { execFile, spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const exec = promisify(execFile);
export const root = resolve(here, "../..");
export const artifacts = join(root, "test-artifacts");
export const PORT = 9333;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function win32(action, args = {}) {
  const params = Object.entries(args).flatMap(([k, v]) => [`-${k}`, String(v)]);
  const { stdout } = await exec("pwsh", ["-NoProfile", "-File", join(here, "win32.ps1"), "-Action", action, ...params]);
  return JSON.parse(stdout);
}

export function launch(exe) {
  const child = spawn(exe, [], {
    detached: false,
    stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT} --mute-audio --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required`,
    },
  });
  return child;
}

export async function targets() {
  const response = await fetch(`http://127.0.0.1:${PORT}/json`);
  return response.json();
}

export async function waitFor(check, { timeout = 15000, interval = 150, what = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await check();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${what}. Last: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

class Page {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener("message", (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else {
        this.listeners.forEach((l) => l(msg));
      }
    });
    // A page that goes away or stops answering must fail the test, never hang the run.
    ws.addEventListener("close", () => {
      for (const { reject } of this.pending.values()) reject(new Error("page connection closed"));
      this.pending.clear();
    });
  }
  send(method, params = {}, timeout = 30000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} got no answer in ${timeout / 1000} s`));
      }, timeout);
      const settle = (fn) => (value) => {
        clearTimeout(timer);
        fn(value);
      };
      this.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  }
  close() {
    this.ws.close();
  }
}

export async function connect(match, timeout = 20000) {
  const target = await waitFor(async () => (await targets()).find((t) => t.webSocketDebuggerUrl && match(t)) ?? false, {
    timeout,
    what: `a page matching ${match}`,
  });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  return new Page(ws);
}

/** Types into an input the way React sees it, optionally submitting its form. */
export async function fill(page, selector, value, submit = false) {
  await waitFor(() => page.eval(`!!document.querySelector(${JSON.stringify(selector)})`), { what: selector });
  await page.eval(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    ${submit ? "input.form.requestSubmit();" : ""}
  })()`);
}

/** Clicks a real control by its accessible name, failing if it isn't on screen. */
export async function click(page, label) {
  const selector = `button[aria-label=${JSON.stringify(label)}]`;
  // Less-used window controls live behind the title bar's More button.
  const present = () => page.eval(`!!document.querySelector(${JSON.stringify(selector)})`);
  // Opening More hides the buttons it replaces, so toggle it until the control shows.
  for (let toggles = 0; toggles < 2 && !(await present()); toggles++) {
    await sleep(300);
    if ((await present()) || !(await page.eval(`!!document.querySelector('button[aria-label="More"]')`))) break;
    await page.eval(`document.querySelector('button[aria-label="More"]').click()`);
    await sleep(250);
  }
  await waitFor(present, { what: `button "${label}"` });
  await page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
}

export const isShell =(t) => t.type === "page" && t.url.startsWith("https://tauri.localhost");
export const isPlayer = (kind) => (t) => t.type === "page" && t.url.includes(`media.localhost/player.html?kind=${kind}`);
