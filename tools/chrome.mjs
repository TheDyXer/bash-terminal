// Headless Chrome over the DevTools protocol, with nothing but Node: for the browser tests and the screenshots.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// one browser command gets this long for its answer, then it fails with its name. The longest in tests/browser.mjs
// is an evaluation that waits 500 ms in the page (about 0.55 s in all); a wait() is many short commands, not one
const COMMAND_MS = 30000;
const CHROME = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => existsSync(p));
const LATE = `no answer from the browser in ${COMMAND_MS / 1000} s`;
/** A request to the browser's own list of tabs, with the same limit as a command; it fails named by its step. */
async function json(url, step, init) {
  try { return await (await fetch(url, { ...init, signal: AbortSignal.timeout(COMMAND_MS) })).json(); }
  catch (e) { throw Object.assign(new Error(`${step}: ${e.name === "TimeoutError" ? LATE : e.message}`), { late: e.name === "TimeoutError" }); }
}

/** Opens `url` in a fresh headless Chrome. Returns { run(js), wait(js, ms), shot(file), size(w, h, mobile), logs, tab(url), close() };
 *  tab(url) is one more tab of the same Chrome, with a close() of its own. */
export async function openPage(url, { width = 1366, height = 768 } = {}) {
  if (!CHROME) throw new Error("no Chrome or Edge found");
  const profile = mkdtempSync(join(tmpdir(), "bash-chrome-"));
  // Chrome takes a free port and writes it into this run's own profile, so the browser a run talks to is its own
  // (a port drawn here could be another run's, whose Chrome would then answer)
  const proc = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", `--window-size=${width},${height}`, "about:blank"], { stdio: "ignore" });
  let port = 0, target;
  for (let i = 0; i < 75 && !target; i++) {
    await sleep(200);
    try {
      // the file is "PORT\n/devtools/browser/ID": read only once both lines are written
      const [p, path] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n");
      if (!port && /^\/devtools\//.test(path || "")) port = +p;
      if (port) target = (await json(`http://127.0.0.1:${port}/json`, "the browser's list of tabs (/json)")).find((t) => t.type === "page");
    } catch (e) { if (e.late) { proc.kill(); throw e; } /* not up yet */ }
  }
  if (!target) { proc.kill(); throw new Error("Chrome did not start"); }
  const page = await connect(target, url);
  return {
    ...page,
    async tab(url) {
      const t = await json(`http://127.0.0.1:${port}/json/new?about:blank`, "a new tab (/json/new)", { method: "PUT" });
      return { ...await connect(t, url), close: () => fetch(`http://127.0.0.1:${port}/json/close/${t.id}`) };
    },
    async close() {
      page.ws.close(); proc.kill(); await sleep(300);
      // Windows can hold a file of the closing browser a while longer (EPERM, EBUSY): a few more tries, then the
      // folder is left in the temp directory, which is no fault of the page
      try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.warn(`the browser's profile ${profile} was left behind: ${e.code || e.message}`); }
    },
  };
}

async function connect(target, url) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, bad) => {
    const timer = setTimeout(() => { ws.close(); bad(new Error(`the connection to the browser: ${LATE}`)); }, COMMAND_MS);
    ws.onopen = () => { clearTimeout(timer); ok(); };
    ws.onerror = () => { clearTimeout(timer); bad(new Error("the connection to the browser could not be opened")); };
  });
  let id = 0;
  const pending = new Map(), logs = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (pending.has(d.id)) { pending.get(d.id).ok(d); pending.delete(d.id); }
    else if (d.method === "Runtime.consoleAPICalled") logs.push(`${d.params.type}: ${d.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
    else if (d.method === "Runtime.exceptionThrown") logs.push("EXCEPTION: " + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
    else if (d.method === "Log.entryAdded") logs.push(`${d.params.entry.level}: ${d.params.entry.text} ${d.params.entry.url || ""}`);
  };
  // a closed connection fails every command still waiting, at once
  ws.addEventListener("close", () => { for (const p of pending.values()) p.bad("the connection to the browser closed"); pending.clear(); });
  /** One browser command. No answer within COMMAND_MS: it fails, named by its method (and an evaluation's first 80 characters). */
  const send = (method, params = {}) => new Promise((ok, bad) => {
    const n = ++id, what = method + (params.expression ? ` ${JSON.stringify(params.expression.slice(0, 80))}` : "");
    const fail = (why) => { clearTimeout(timer); pending.delete(n); bad(new Error(`${what}: ${why}`)); };
    const timer = setTimeout(() => fail(`no answer from the browser in ${COMMAND_MS / 1000} s`), COMMAND_MS);
    if (ws.readyState !== WebSocket.OPEN) return fail("the connection to the browser is closed");
    pending.set(n, { ok: (d) => { clearTimeout(timer); ok(d); }, bad: fail });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  await send("Runtime.enable"); await send("Log.enable"); await send("Page.enable");
  await send("Page.navigate", { url });
  const run = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) throw new Error("page: " + (r.result.exceptionDetails.exception?.description || JSON.stringify(r.result.exceptionDetails).slice(0, 400)));
    return r.result.result.value;
  };
  return {
    run, logs, send, ws,
    /** Polls until the expression is truthy, and returns its value. */
    async wait(expression, ms = 30000) {
      const end = Date.now() + ms;
      for (;;) {
        const v = await run(expression).catch(() => null);
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for: ${expression}`);
        await sleep(100);
      }
    },
    size: (w, h, mobile = false) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile }),
    async shot(file) { writeFileSync(file, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).result.data, "base64")); return file; },
  };
}
