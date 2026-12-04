// The built site in headless Chrome: node tests/browser.mjs [scenario ...]     (all of them without a name)
//   BASH_URL=https://bash.colombus.fun/ node tests/browser.mjs      the same against the live site (no "norelay", "offline", "debugstart")
// Build first (node build.mjs). Screenshots go to out/shots/. The "net" scenario needs the internet and says so when it is not there.
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../tools/serve.mjs";
import { openPage } from "../tools/chrome.mjs";
import { createRelay } from "../proxy/server.mjs";
import { DISTROS } from "../src/distros.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const LIVE = process.env.BASH_URL || "";
const shots = root + "out/shots/";
mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (ok, text) => { if (!ok) throw new Error(text); };

/** A server of the built site on a free port; relay: with the terminal's internet on /wisp/. mounts: more of serve()'s
 *  (a path mounted on a folder that is not there is refused with a 404). hold(url): a promise the answer to that
 *  request waits for (a slow or hung download), or null; a number instead: that status, no file. */
async function site(relay = true, mounts = {}, hold = null) {
  if (LIVE) return { url: LIVE, close() {} };
  const sent = { img: 0 };      // bytes of disk images the server sent
  const server = await serve(0, { "/": root + "dist/site", ...mounts }, (path, n) => { if (path.startsWith("/img/")) sent.img += n; });
  if (hold) {
    const [answer] = server.listeners("request"); server.removeAllListeners("request");
    server.on("request", async (req, res) => { const status = await hold(req.url); if (status > 0) res.writeHead(status).end(); else answer(req, res); });
  }
  const url = `http://127.0.0.1:${server.address().port}/`;
  if (relay) server.on("upgrade", createRelay({ origins: [url.slice(0, -1)], log: () => {} }).upgrade);
  return { url, sent, close() { server.closeAllConnections(); server.close(); } };
}
/** The page, with the Linux up and its prompt in the terminal (every image's prompt is "~/project ⇒"). */
async function ready(url, size) {
  const page = await openPage(url, size);
  await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
  return page;
}
const type = (page, text) => page.run(`T.term.input(${JSON.stringify(text)})`);
const shows = (page, text, ms = 30000) => page.wait(`T.screen().includes(${JSON.stringify(text)})`, ms).catch(async () => { throw new Error(`the terminal never showed ${JSON.stringify(text)}; it shows:\n${await page.run("T.screen()")}`); });
const click = (page, id) => page.run(`document.getElementById(${JSON.stringify(id)}).click()`);
const state = (page) => page.run(`document.getElementById("state").textContent`);
const setCode = (page, text) => page.run(`(() => { const ta = document.getElementById("src"); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event("input")); })()`);
const example = async (page, id) => { await page.run(`(() => { const s = document.getElementById("examples"); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event("change")); })()`); await page.wait(`document.getElementById("ask").open`); await click(page, "ask-yes"); };
// real key presses, as a keyboard sends them to the element that has the focus
const KEYS = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27, Tab: 9 };
const press = async (page, ...keys) => { for (const k of keys) for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: KEYS[k] }); };
const pickD = (page, id) => page.run(`document.querySelector('#distros [data-d="${id}"]').click()`);
const runs = (page, id, ms = 60000) => page.wait(`T.distro === "${id}" && T.ready && T.screen().endsWith('⇒') && !document.querySelector("#distros button:disabled")`, ms);
const noticeText = (page) => page.run(`document.getElementById("notice").hidden ? "(no notice)" : document.getElementById("notice-text").textContent`);
// what the page shows as the chosen distro, everywhere: the remembered choice, the colours, the pressed button, the menu
const shownDistro = (page) => page.run(`[localStorage.getItem("bash.distro"), document.documentElement.dataset.distro, document.querySelector('#distros [aria-pressed="true"]')?.dataset.d, document.getElementById("distro").value].join()`);
/** Serves a page's own script changed: each [from, to] replaced once. For a Linux that does not answer, a hook, and
 *  the like, which the page cannot be made to do from outside. A `from` that is not there is said by page.edits(). */
async function rewrite(page, file, ...pairs) {
  const missing = [];
  let served = 0;
  page.edits = () => (served ? missing : [`${file} was never fetched`]);
  page.ws.addEventListener("message", async (m) => {
    const d = JSON.parse(m.data);
    if (d.method !== "Fetch.requestPaused" || !d.params.request.url.endsWith("/" + file)) return;
    try {
      let js = Buffer.from((await page.send("Fetch.getResponseBody", { requestId: d.params.requestId })).result.body, "base64").toString();
      for (const [from, to] of pairs) if (js.includes(from)) js = js.replace(from, to); else missing.push(`${file}: ${from}`);
      served++;
      const headers = (d.params.responseHeaders || []).filter((h) => !/^content-length$/i.test(h.name));
      await page.send("Fetch.fulfillRequest", { requestId: d.params.requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(js).toString("base64") });
    } catch (e) {      // the page closed meanwhile: nothing to serve. Anything else fails the scenario's clean()
      if (page.ws.readyState === WebSocket.OPEN) page.logs.push(`EXCEPTION: serving the changed ${file}: ${e.message}`);
    }
  });
  await page.send("Fetch.enable", { patterns: [{ urlPattern: "*/" + file, requestStage: "Response" }] });
}
/** The page with a changed script: no service worker (it would answer the script itself), the Linux up. */
async function rewritten(url, file, ...pairs) {
  const page = await openPage("about:blank", { width: 1440, height: 900 });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete Navigator.prototype.serviceWorker" });
  await rewrite(page, file, ...pairs);
  await page.send("Page.navigate", { url });
  await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
  assert(!page.edits().length, "the script was not changed as the test needs: " + page.edits().join(" | "));
  return page;
}
// nothing may go wrong quietly: no exception, nothing the content security policy refused (the analytics script is not served here)
// On the live site Cloudflare adds two scripts of its own to the page (its beacon and an inline one), and the policy
// refuses both, on purpose. The local runs, where nothing is added, show that the page itself has no inline script.
const CLOUDFLARE = /cloudflareinsights\.com|Executing inline script/;
const clean = (page) => { const bad = page.logs.filter((l) => /EXCEPTION|Content Security Policy|Refused to/i.test(l) && !/\/u\/m\.js/.test(l) && !(LIVE && CLOUDFLARE.test(l))); assert(!bad.length, "the page logged:\n" + bad.join("\n")); };
// everything the page fetched is from its own origin; on the live site the browser still lists Cloudflare's beacon,
// which is let through only when the log shows the policy refused it
const ownOrigin = async (page) => {
  const refused = LIVE && page.logs.some((l) => /cloudflareinsights/.test(l) && /Content Security Policy|Refused to/i.test(l));
  const away = (await page.run(`performance.getEntriesByType("resource").map((r) => r.name).filter((n) => new URL(n).origin !== location.origin)`))
    .filter((n) => !(refused && new URL(n).hostname === "static.cloudflareinsights.com"));
  assert(!away.length, "something was fetched from another site: " + away.join(" "));
};

// how many lines a long status takes (two at most, then it is cut); negative when they do not fit in the band
const statusLines = `(() => { const s = document.getElementById("state"), was = s.textContent; s.textContent = "a long line of status ".repeat(40); const cs = getComputedStyle(s);
  const n = Math.round((s.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight));
  const b = s.closest("header").getBoundingClientRect(), r = s.getBoundingClientRect(); s.textContent = was; return r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 ? n : -n; })()`;
// the longest message without a file name (Run while a program runs), said as an error, is shown whole, not cut
const BUSY = "The terminal is busy. End its program (Stop or Ctrl+C), then press Run again";
const STARTING = "Starting the debugger…", NO_START = "The debugger did not start: press Debug to try again";
// run before a page's scripts: the distro and the browser bar's colour as the page is when <body> begins, before app.js
const FIRST = `new MutationObserver((m, o) => { if (document.body) { o.disconnect(); window.first = document.documentElement.dataset.distro + " " + document.querySelector('meta[name="theme-color"]')?.content; } }).observe(document, { childList: true, subtree: true })`;
// run before a page's scripts: every text the status line shows, from the page's start
const SAID = `window.said = []; new MutationObserver(() => { const s = document.getElementById("state"); if (s && s.textContent !== window.said.at(-1)) window.said.push(s.textContent); }).observe(document, { childList: true, subtree: true, characterData: true })`;
const SWITCHING = ["Starting Ubuntu: 11 MB the first time, kept for next time", "Ubuntu runs now. Installed programs and grey files stay behind.", "Press Enter to start Ubuntu, or Escape to stay on Debian"];
const longestWhole = `(() => { const s = document.getElementById("state"), was = s.textContent, kind = s.dataset.kind;
  s.textContent = ${JSON.stringify(BUSY)}; s.dataset.kind = "err"; const ok = s.scrollHeight <= s.clientHeight + 1; s.textContent = was; s.dataset.kind = kind; return ok; })()`;
// where its status has a row of its own, the row does not change height with the message: true, or the editor's two tops
const noJump = `(() => { const s = document.getElementById("state"), was = s.textContent, top = () => document.getElementById("ed").getBoundingClientRect().top;
  s.textContent = "Ready"; const a = top(); s.textContent = "a long line of status ".repeat(40); const b = top(); s.textContent = was;
  return Math.abs(a - b) < 0.5 || a + " / " + b; })()`;
// a record of the browser's copy of the project, as it is stored ("(none)" when there is none)
const idbGet = (key) => `new Promise((ok) => { const r = indexedDB.open("bash"); r.onerror = () => ok("(open failed)");
  r.onsuccess = () => { const q = r.result.transaction("project").objectStore("project").get(${JSON.stringify(key)}); q.onsuccess = () => { r.result.close(); ok(q.result === undefined ? "(none)" : q.result); }; }; })`;
// the editor's cell as app.js uses it, against one measured now in the page's font
const cellOk = `(() => { const p = document.createElement("span"); p.textContent = "0".repeat(50); document.getElementById("hl").append(p); const w = p.getBoundingClientRect().width / 50; p.remove();
  return Math.abs(T.cell[0] - w) < 0.01 && T.cell[1] === parseFloat(getComputedStyle(document.getElementById("src")).lineHeight); })()`;
// the contrast of an element's text against the first background under it that is not see-through
const ratioOf = (sel) => `(() => {
  const px = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgb = (c) => { px.clearRect(0, 0, 1, 1); px.fillStyle = c; px.fillRect(0, 0, 1, 1); return [...px.getImageData(0, 0, 1, 1).data]; };
  const lum = (c) => c.slice(0, 3).map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  let el = document.querySelector(${JSON.stringify(sel)}), bg;
  for (let e = el; e && !bg; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c[3] > 0) bg = c; }
  const a = lum(rgb(getComputedStyle(el).color)), b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); })()`;
// the contrast of the bar on the line that runs next (its inset shadow) against the editor's background
const barRatio = `(() => {
  const px = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgb = (c) => { px.clearRect(0, 0, 1, 1); px.fillStyle = c; px.fillRect(0, 0, 1, 1); return [...px.getImageData(0, 0, 1, 1).data]; };
  const lum = (c) => c.slice(0, 3).map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const a = lum(rgb(getComputedStyle(document.querySelector("#lines .ln.pc")).boxShadow.match(/rgba?\\([^)]*\\)/)[0])), b = lum(rgb(getComputedStyle(document.getElementById("gut")).backgroundColor));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); })()`;
// the package manager's label on a button that is not pressed, on each distro's band: each layer under it (the band,
// the buttons' row) and the label (its colour at its opacity) drawn as the browser draws them -> "id ratio, ..."
const labelRatios = `(() => {
  const px = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const lum = (c) => c.slice(0, 3).map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const html = document.documentElement, was = html.dataset.distro, out = [];
  for (const id of ${JSON.stringify(DISTROS.map((d) => d.id))}) {
    html.dataset.distro = id;
    const small = document.querySelector('#distros button[aria-pressed="false"] small'), layers = [];
    for (let e = small.parentElement; e; e = e.parentElement) { layers.unshift(getComputedStyle(e).backgroundColor); if (e.tagName === "HEADER") break; }
    px.globalAlpha = 1; px.clearRect(0, 0, 1, 1);
    for (const c of layers) { px.fillStyle = c; px.fillRect(0, 0, 1, 1); }
    const bg = [...px.getImageData(0, 0, 1, 1).data];
    px.globalAlpha = +getComputedStyle(small).opacity; px.fillStyle = getComputedStyle(small).color; px.fillRect(0, 0, 1, 1);
    const a = lum([...px.getImageData(0, 0, 1, 1).data]), b = lum(bg);
    out.push(id + " " + ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2) + (small.offsetParent ? "" : " (not shown)"));
  }
  html.dataset.distro = was;
  return out.join(", "); })()`;
// a click in the middle of the element lands on it (the tests' click() is el.click(), which a covered button passes)
const onTop = (page, id) => page.run(`(() => { const el = document.getElementById(${JSON.stringify(id)}), r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`);
// no Latin Extended file has been fetched (a letter of both ranges, like œ, must come from the Latin file)
const noExt = `performance.getEntriesByType("resource").every((r) => !/latin-ext/.test(r.name))`;
const painted = `new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))).then(() => document.fonts.ready).then(() => true)`;
// the lowest contrast of a program's colours in the terminal against its background: a folder of ls --color (bold, so
// bright blue), plain blue (xterm's own is 3.49:1 on B's terminal) and grey (bright black, SGR 90: 1.87:1 in A)
async function termRatio(page) {
  await type(page, "mkdir -p blue.d; clear; ls --color=always -d blue.d; printf '\\033[34mplain.blue\\033[0m \\033[90mgrey.text\\033[0m\\n'\r");
  await page.wait(`[...document.querySelectorAll(".xterm-rows span")].some((s) => s.textContent === "grey.text")`, 10000);
  return page.run(`(() => {
    const lum = (rgb) => rgb.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
    const bg = lum(T.term.options.theme.background.match(/[0-9a-f]{2}/gi).map((h) => parseInt(h, 16)));
    return Math.min(...["blue.d", "plain.blue", "grey.text"].map((t) => {
      const fg = lum(getComputedStyle([...document.querySelectorAll(".xterm-rows span")].find((s) => s.textContent === t)).color.match(/\\d+/g).slice(0, 3).map(Number));
      return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    }));
  })()`);
}

const SCENARIOS = {
  // the first visit: the editor shows the example, Run types the command, the script talks in the terminal
  async run() {
    const s = await site(), page = await ready(s.url);
    try {
      assert(/^Debian 13 · bash 5\.\d+\.\d+$/.test(await page.run(`document.getElementById("engine").textContent`)), "the chip does not name Debian and bash");
      assert((await page.run(`document.getElementById("src").value`)).includes("What is your name?"), "the first example is not in the editor");
      assert(+(await page.run(`document.getElementById("split").getAttribute("aria-valuenow")`)) > 80, "the bar between editor and terminal does not say where it is (Lighthouse: aria-required-attr)");
      await click(page, "run");
      await shows(page, "bash script.sh");
      await shows(page, "What is your name?");
      assert(await page.run(`document.activeElement.closest("#term") !== null`), "after Run the keyboard is not in the terminal");
      // a second Run must not type into the script's question
      await click(page, "run");
      await page.wait(`document.getElementById("state").textContent.includes("busy")`);
      await type(page, "Anna\r");
      await shows(page, "Hello, Anna!");
      await shows(page, "Linux on aarch64");
      assert((await state(page)).startsWith("Ready"), "the busy message stayed after the visitor answered the script: " + await state(page));
      assert(!(await page.run("T.screen()")).includes("cd ~/project"), "Run went to ~/project although the shell was there");
      assert(!(await page.run("T.screen()")).includes("bash script.shbash"), "the second Run typed into the running script");
      // Stop is Ctrl+C
      await type(page, "sleep 300\r"); await sleep(500);
      await click(page, "stop");
      await shows(page, "^C");
      await page.shot(shots + "desktop.png");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // what is typed reaches ~/project at once; bash's own check marks the bad line and unmarks it when it is fixed
  async files() {
    const s = await site(), page = await ready(s.url);
    try {
      await setCode(page, "echo one-$((40 + 2))\n");
      // the write is in once the file has it; Run only when the shell is back at its prompt (while ls runs it is busy, and types nothing)
      await type(page, "until grep -q one- script.sh; do sleep 0.2; done; cat script.sh; ls\r");
      await shows(page, "echo one-$((40 + 2))");
      await page.wait("T.screen().endsWith('⇒')", 10000);
      await click(page, "run");
      await shows(page, "one-42");
      await example(page, "bug");
      await page.wait(`document.querySelector(".ln.error")`, 15000);
      const mark = await page.run(`[document.querySelector(".ln.error").textContent, document.querySelector(".ln.error").title, document.getElementById("state").textContent]`);
      assert(mark[0] === "9" && /syntax error near unexpected token .done'/.test(mark[1]) && mark[2].startsWith("bugs.sh, line 9:"), "the mark is not bash's message for line 9: " + mark);
      await setCode(page, (await page.run(`document.getElementById("src").value`)).replace("while [ $count -gt 0 ]\n", "while [ $count -gt 0 ]; do\n"));
      await page.wait(`!document.querySelector(".ln.error") && document.getElementById("state").textContent.startsWith("Ready")`, 15000);
      // the example's two files are both there, and everything of the project before is gone, names the page does not handle too
      await type(page, "touch .env 'a b.txt'; echo touched-$((6 * 7))\r"); await shows(page, "touched-42");
      await example(page, "lib");
      // the example's files are written after the folder was emptied: once both are there, the emptying is done
      await type(page, "until [ -f ~/project/lib.sh ] && [ -f ~/project/main.sh ]; do sleep 0.2; done; clear; ls -A ~/project\r");
      await shows(page, "lib.sh  main.sh");
      assert(!/bugs\.sh|script\.sh|\.env|a b\.txt/.test((await page.run("T.screen()")).split("ls -A ~/project").pop()), "files of the project before are still in ~/project");
      await click(page, "run");
      await shows(page, "the sum of 2 and 3 is 5");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // curl in the tab reaches a web site through the relay, and neither this computer nor a home network
  async net() {
    if (!(await fetch("https://example.com/", { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false))) return "SKIPPED: no internet here";
    const s = await site(), page = await ready(s.url);
    try {
      await type(page, "curl -sS -m 40 -o /dev/null -w 'code=%{http_code}\\n' https://example.com/\r");
      await shows(page, "code=200", 60000);
      await type(page, "curl -sS -m 8 -o /dev/null -w 'home=%{http_code}\\n' http://192.168.1.1/ ; echo end-$?\r");
      await shows(page, "end-", 30000);
      assert(!/home=[1-5]\d\d/.test(await page.run("T.screen()")), "an address of a home network answered");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the relay is not there (switched off, or the visitor is offline): everything but the internet works
  async norelay() {
    if (LIVE) return "SKIPPED: the live site has its relay";
    const s = await site(false), page = await ready(s.url);
    try {
      await click(page, "run");
      await shows(page, "What is your name?");
      await type(page, "Ben\r");
      await shows(page, "Hello, Ben!");
    } finally { await page.close(); s.close(); }
  },
  // a second visit without any server: the service worker has kept what the first one used
  async offline() {
    if (LIVE) return "SKIPPED: needs a server it can switch off";
    const s = await site(), page = await ready(s.url);
    try {
      assert(await page.run("!!navigator.serviceWorker.controller"), "the service worker did not take over before the Linux was fetched");
      await click(page, "run"); await shows(page, "What is your name?");
      await sleep(3000);      // the chunks of the image are stored a moment after they arrive
      s.close();
      await page.send("Page.reload");
      await sleep(500);
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 60000);
      await click(page, "run"); await shows(page, "What is your name?");
    } finally { await page.close(); s.close(); }
  },
  // a phone, in both looks: one screen, nothing wider than it, the files a drawer, keys for a finger, Run works
  async phone() {
    const s = await site(), page = await openPage("about:blank", { width: 390, height: 844 });
    const closed = `(document.getElementById("files").getBoundingClientRect().right <= 0 || getComputedStyle(document.getElementById("files")).visibility === "hidden")`;
    const open = `(document.getElementById("files").getBoundingClientRect().left >= 0 && getComputedStyle(document.getElementById("files")).visibility === "visible")`;
    const height = (sel) => page.run(`document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect().height`);
    const key = async (k, code) => { for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }); };
    const centre = async (id) => JSON.parse(await page.run(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
    const touch = async (id) => { const p = await centre(id); await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] }); await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); };
    const size = async (w, h, mobile) => { await page.size(w, h, mobile); await page.wait(`innerWidth === ${w} && innerHeight === ${h}`); };
    try {
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });      // a finger: (pointer: coarse)
      await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });      // focus events as in a window that has the focus
      await page.size(390, 844, true);
      await page.send("Page.navigate", { url: s.url });
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      for (const look of ["b", "a"]) {
        if (look === "a") { await page.run(`setLook("a")`); await page.wait(`getComputedStyle(document.body).backgroundColor === "rgb(11, 34, 40)"`); }
        const m = await page.run(`[document.documentElement.classList.contains("phone"), document.documentElement.scrollWidth, innerWidth, document.documentElement.scrollHeight, innerHeight, T.term.cols, T.term.rows]`);
        assert(m[0], "the page does not know it is on a phone");
        assert(m[1] <= m[2] && m[3] <= m[4], `${look}: the page is larger than the screen: ${m}`);
        assert(m[5] >= 36 && m[6] >= 8, `${look}: the terminal is too small to use: ${m[5]} x ${m[6]}`);
        assert((await page.run(statusLines)) === 2, `${look}: a long status line does not take two lines on a phone`);
        assert(await page.run(`getComputedStyle(document.querySelector(".mark")).display === "none"`), `${look}: the wordmark is shown on a phone`);
        // the band: the distro and the keys on one row, the status under them
        assert(await page.run(`Math.abs(document.getElementById("distros").getBoundingClientRect().top - document.getElementById("run").getBoundingClientRect().top) < 12`), `${look}: the band takes more than two rows`);
        for (const id of ["run", "stop", "files-btn", "help-btn", "settings-btn"]) assert((await height("#" + id)) >= 42, `${look}: ${id} is too small to touch`);
        for (const sel of ["#tabs .tx", "#engine", "#add"]) assert((await height(sel)) >= 24, `${look}: ${sel} is too small to touch`);
        // the files: a drawer over the editor, closed at the start, opened by Files, closed by a file or by Escape
        assert(await page.run(closed), `${look}: the drawer is open at the start`);
        assert(await page.run(`document.getElementById("files-btn").getAttribute("aria-expanded") === "false"`), `${look}: Files does not say the drawer is closed`);
        await click(page, "files-btn");
        await page.wait(open, 5000).catch(() => { throw new Error(`${look}: Files did not open the drawer`); });
        assert(await page.run(`document.getElementById("files-btn").getAttribute("aria-expanded") === "true" && document.activeElement.closest("#files") !== null`), `${look}: the open drawer does not have the keyboard`);
        assert(await page.run(`document.getElementById("files").getBoundingClientRect().width >= 240`), `${look}: the drawer is too narrow for names`);
        await page.shot(shots + `phone-files-${look}.png`);
        await page.run(`document.querySelector('#files [data-path="script.sh"]').click()`);
        await page.wait(closed, 5000).catch(() => { throw new Error(`${look}: choosing a file did not close the drawer`); });
        await click(page, "files-btn");
        await page.wait(open, 5000);
        for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await page.wait(closed, 5000).catch(() => { throw new Error(`${look}: Escape did not close the drawer`); });
        assert((await page.run("document.activeElement.id")) === "files-btn", `${look}: after Escape the keyboard is not on Files`);
        // Escape while a name is typed in the drawer cancels the name only
        await click(page, "files-btn"); await page.wait(open, 5000);
        await key("F2", 113); await page.wait(`document.querySelector("#files input.rn")`, 5000);
        await key("Escape", 27); await page.wait(`!document.querySelector("#files input.rn")`, 5000);
        assert(await page.run(`${open} && document.getElementById("files").classList.contains("open")`), `${look}: Escape on a name closed the drawer`);
        // the keyboard leaves the drawer (Tab): it closes
        await key("Tab", 9);
        await page.wait(closed, 5000).catch(async () => { throw new Error(`${look}: the keyboard left the drawer (to ${await page.run("document.activeElement.id || document.activeElement.className")}) and it stayed open`); });
        // a finger on something outside it that takes no focus (the status line): it closes
        await click(page, "files-btn"); await page.wait(open, 5000);
        await touch("state");
        await page.wait(closed, 5000).catch(() => { throw new Error(`${look}: a touch outside the drawer did not close it`); });
        // the status row keeps its height; the bar between editor and terminal is a 24 px target
        const jump = await page.run(noJump);
        assert(jump === true, `${look}: a two-line status moves the editor: ` + jump);
        const sp = await centre("split");
        for (const dy of [-11, 11]) assert(await page.run(`document.elementFromPoint(${sp.x}, ${sp.y + dy})?.id === "split"`), `${look}: the bar between editor and terminal is not a 24 px target (${dy} px from its middle)`);
        // Help opens at its top, with the keyboard on its title, and gives the keyboard back to its button
        await page.run(`document.getElementById("help-btn").focus(); document.getElementById("help-btn").click()`);
        await page.wait(`document.getElementById("help").open`);
        assert(await page.run(`document.activeElement.id === "help-title" && document.getElementById("help").scrollTop === 0`), `${look}: Help did not open at its top: on ` + await page.run(`document.activeElement.id || document.activeElement.tagName`) + ", scrolled " + await page.run(`document.getElementById("help").scrollTop`));
        if (look === "b") await page.shot(shots + "phone-help-b.png");
        await page.run(`document.querySelector("#help form button").click()`);
        await page.wait(`!document.getElementById("help").open && document.activeElement.id === "help-btn"`, 5000).catch(() => { throw new Error(`${look}: closing Help did not give the keyboard back to its button`); });
        // at 360 px the busy message is whole
        await size(360, 740, true);
        assert(await page.run(longestWhole), `${look}: at 360 px the busy message is cut`);
        await size(390, 844, true);
        await click(page, "run"); await shows(page, "bash script.sh");
        await page.wait("T.screen().includes('What is your name?')"); await type(page, "x\r"); await page.wait("T.screen().endsWith('⇒')", 10000);
        await page.run("T.term.clear()");
        await page.shot(shots + `phone-${look}.png`);
      }
      // the window leaves the phone's layout with the drawer open, and comes back: closed, and the editor's cell measured again
      await click(page, "files-btn"); await page.wait(open, 5000);
      await size(1200, 844, false);
      await page.wait(`!document.documentElement.classList.contains("phone")`);
      assert(await page.run(`!document.getElementById("files").classList.contains("open") && document.getElementById("files-btn").getAttribute("aria-expanded") === "false"`), "the drawer stayed open when the window left the phone's layout");
      assert(await page.run(cellOk), "the editor's cell was not measured again when the window left the phone's layout");
      await size(390, 844, true);
      await page.wait(`document.documentElement.classList.contains("phone")`);
      // (it may slide out from where the wide layout had it: waited for)
      await page.wait(`${closed} && !document.getElementById("files").classList.contains("open")`, 5000).catch(() => { throw new Error("the drawer is open again when the window came back to the phone's layout"); });
      assert(await page.run(cellOk), "the editor's cell was not measured again when the window came back to the phone's layout");
      // a phone on its side: the drawer shows at least four whole rows
      await type(page, "touch f1.txt f2.txt f3.txt f4.txt f5.txt\r");
      await page.wait(`T.tree().filter((e) => /^f\\d\\.txt$/.test(e.path)).length === 5`, 8000);
      await size(844, 390, true);
      await page.wait(`document.documentElement.classList.contains("phone")`);
      await click(page, "files-btn"); await page.wait(open, 5000);
      const rows = await page.run(`(() => { const t = document.querySelector('#files [role="tree"]').getBoundingClientRect();
        return [...document.querySelectorAll('#files [role="treeitem"]')].filter((r) => { const b = r.getBoundingClientRect(); return b.top >= t.top - 0.5 && b.bottom <= t.bottom + 0.5; }).length; })()`);
      assert(rows >= 4, `on a phone on its side the drawer shows ${rows} whole rows`);
      await page.shot(shots + "phone-files-844x390.png");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a file made in the terminal shows up, opens, and survives a reload; a big one and a binary one are grey
  async tree() {
    const s = await site(), page = await ready(s.url);
    try {
      // a file made in the terminal comes before script.sh, and no tab was touched: a reload opens script.sh, the tab that was open
      await type(page, "echo first > a.sh\r");
      await page.wait(`${idbGet("a.sh")}.then((v) => v === "first\\n")`, 8000);
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await page.wait(`T.tree().some((e) => e.path === "a.sh")`, 8000);
      const tabs = await page.run(`JSON.stringify([[...document.querySelectorAll("#tabs .nm")].map((n) => n.textContent), document.querySelector("#tabs .on .nm")?.textContent])`);
      assert(tabs === JSON.stringify([["script.sh"], "script.sh"]), "after a reload the tabs are not the ones that were open: " + tabs);
      await type(page, "echo hi > made.txt; mkdir lib .git; echo x > lib/a.sh; echo ref > .git/HEAD; head -c 2000000 /dev/urandom > big.bin; printf 'a\\0b' > bin.dat\r");
      await page.wait(`T.tree().some((e) => e.path === "made.txt") && T.tree().some((e) => e.path === "big.bin" && e.grey === "size")`, 8000);      // listed while it is written, it is not grey yet
      const t = await page.run("JSON.stringify(T.tree())");
      const of = (p) => JSON.parse(t).find((e) => e.path === p);
      assert(of("lib").dir && of("lib/a.sh") && !of("made.txt").grey, "the tree does not show the folder as it is: " + t);
      // a grey folder starts closed, and opens like any other
      assert(of(".git")?.grey === "name" && !of(".git/HEAD"), "the grey folder .git does not start closed: " + t);
      await page.run(`document.querySelector('#files [data-path=".git"]').click()`);
      await page.wait(`T.tree().some((e) => e.path === ".git/HEAD")`, 5000).catch(() => { throw new Error("a click did not open the grey folder"); });
      assert(of("big.bin").grey === "size", "a 2 MB file is not grey");
      await page.wait(`T.tree().find((e) => e.path === "bin.dat").grey === "binary"`, 8000);
      await page.run(`document.querySelector('#files [data-path="made.txt"]').click()`);
      await page.wait(`document.getElementById("src").value === "hi\\n"`);
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await page.wait(`T.tree().some((e) => e.path === "lib/a.sh")`, 8000);
      // the text files came back, the grey ones did not
      await type(page, `echo "[$(cat made.txt)|$(cat lib/a.sh)]"; ls big.bin; ls bin.dat\r`);
      await shows(page, "[hi|x]");
      await shows(page, "cannot access 'big.bin': No such file"); await shows(page, "cannot access 'bin.dat': No such file");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the terminal changes a file while its tab has typed text: the typed text stays, and the page says so
  async clash() {
    const s = await site(), page = await ready(s.url);
    try {
      // typing alone, nothing done in the terminal: no clash, also not after the page reads its own write once more
      await setCode(page, "first\n"); await sleep(1000); await setCode(page, "second\n"); await sleep(4500);
      assert(!(await state(page)).includes("changed in the terminal"), "typing alone was called a clash: " + await state(page));
      await page.run(`(() => { const ta = document.getElementById("src"); ta.value = "typed\\n"; ta.dispatchEvent(new Event("input")); T.hold(true); })()`);
      await type(page, "echo terminal > script.sh\r"); await sleep(2500);
      await page.run("T.hold(false)");
      await page.wait(`document.getElementById("state").textContent.includes("your text was kept")`, 8000);
      assert((await page.run(`document.getElementById("src").value`)) === "typed\n", "the typed text was replaced");
      await type(page, "cat script.sh\r"); await shows(page, "typed");
    } finally { await page.close(); s.close(); }
  },
  // ~/project removed or moved in the terminal never means "these files were deleted"
  async missing() {
    const s = await site(), page = await ready(s.url);
    const said = (t) => page.wait(`document.getElementById("state").textContent.includes(${JSON.stringify(t)})`, 8000);
    // every file of the project is in the folder and in the tree
    const whole = async (tag) => {
      // the put-back writes one file after the other: wait for all three
      await type(page, `until [ -f ~/project/lib/a.sh ] && [ -f ~/project/notes.txt ] && [ -f ~/project/script.sh ]; do sleep 0.3; done; echo "[${tag}:$(cat ~/project/notes.txt)|$(cat ~/project/lib/a.sh)|$(head -c 9 ~/project/script.sh)]"\r`);
      await shows(page, `[${tag}:note-one|lib-two|#!/bin/ba]`);
      await page.wait(`["script.sh", "notes.txt", "lib", "lib/a.sh"].every((p) => T.tree().some((e) => e.path === p))`, 8000);
    };
    try {
      await type(page, "echo note-one > notes.txt; mkdir lib; echo lib-two > lib/a.sh; cd ~\r");
      await page.wait(`T.tree().some((e) => e.path === "lib/a.sh")`, 8000);
      // (a) removed, then one character typed in the editor
      await type(page, "rm -rf ~/project\r");
      await said("is missing in the terminal");
      await setCode(page, (await page.run(`document.getElementById("src").value`)) + "#\n");
      await said("your files were put back");
      await whole("a");
      // (b) removed and made again in one go, nothing typed
      await type(page, "rm -rf ~/project; mkdir ~/project\r");
      await whole("b");
      // (c) moved away, a file changed there, moved back: that file is read, not overwritten with the page's old text
      await page.run(`document.querySelector('#files [data-path="notes.txt"]').click()`);
      await page.wait(`document.getElementById("src").value === "note-one\\n"`);
      await type(page, "mv ~/project ~/p2\r");
      await said("is missing in the terminal");
      await type(page, "echo changed > ~/p2/notes.txt; mv ~/p2 ~/project\r");
      await page.wait(`document.getElementById("src").value === "changed\\n"`, 8000);
      await type(page, `echo "[c:$(cat ~/project/notes.txt)]"\r`); await shows(page, "[c:changed]");
      // and all of it after a reload
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await page.wait(`["script.sh", "notes.txt", "lib", "lib/a.sh"].every((p) => T.tree().some((e) => e.path === p))`, 8000);
      await type(page, `echo "[r:$(cat notes.txt)|$(cat lib/a.sh)]"\r`); await shows(page, "[r:changed|lib-two]");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // two tabs of the site in one browser: only the first keeps the project, the second's changes stay in that tab
  async twotabs() {
    const s = await site(), first = await ready(s.url);
    let second = null;
    try {
      await type(first, "echo mine > first.txt\r");
      await first.wait(`T.tree().some((e) => e.path === "first.txt")`, 8000);
      second = await first.tab(s.url);      // the same Chrome, so the same storage
      await second.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      assert(await second.run(`!document.getElementById("notice").hidden && document.getElementById("notice-text").textContent === "This project is open in another tab, so what you change here is not kept. To work here, close the other tab, then reload this one."`), "the second tab does not say that it keeps nothing");
      assert(await second.run(`T.tree().some((e) => e.path === "first.txt")`), "the second tab did not start from the stored project");
      const saved = await first.run(`localStorage.getItem("bash.v2")`);
      await example(second, "lib");
      await second.wait(`T.tree().some((e) => e.path === "main.sh")`, 8000);
      await second.run(`document.querySelector('#files [data-path="lib.sh"]').click()`);
      await second.wait(`document.querySelector('#tabs .on .nm').textContent === "lib.sh"`);
      assert((await first.run(`localStorage.getItem("bash.v2")`)) === saved, "the second tab wrote over the first tab's open files");
      // the second tab may run another distro; the first tab's choice stays
      await pickD(second, "alpine");
      await runs(second, "alpine");
      assert((await first.run(`localStorage.getItem("bash.distro")`)) === null, "the second tab wrote the remembered distro: " + await first.run(`localStorage.getItem("bash.distro")`));
      await first.run("location.reload()");
      await first.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      assert((await first.run("T.distro")) === "debian", "the first tab started the second tab's distro: " + await first.run("T.distro"));
      await first.wait(`T.tree().some((e) => e.path === "first.txt")`, 8000);
      assert(!(await first.run(`T.tree().some((e) => e.path === "main.sh")`)), "the second tab's example reached the first tab's project");
      assert(await first.run(`document.getElementById("notice").hidden`), "the first tab says it keeps nothing");
      clean(first);
    } finally { await second?.close(); await first.close(); s.close(); }
  },
  // a visitor of version 1 comes back
  async migrate() {
    const s = await site(), first = await ready(s.url);
    try {
      await first.run(`(async () => { indexedDB.deleteDatabase("bash"); localStorage.clear(); localStorage.setItem("bash.v1", JSON.stringify({ files: [{ name: "old.sh", text: "echo old\\n" }, { name: "names.txt", text: "a\\n" }], cur: 1, bottom: 0 })); location.reload(); })()`);
      await first.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await first.wait(`T.tree().some((e) => e.path === "old.sh")`, 8000);
      assert((await first.run(`document.getElementById("src").value`)) === "a\n", "the tab that was open is not open");
      assert((await first.run(`localStorage.getItem("bash.v1")`)) === null, "version 1's copy is still there");
    } finally { await first.close(); s.close(); }
  },
  // a tab of version 1 left open writes its copy after this version has a project: what differs comes in as from-v1/,
  // once; records of another build are taken by their text or skipped, never in the way of the rest
  async fromv1() {
    const s = await site(), page = await ready(s.url);
    const FROM = "Text from a tab of the old version is in the folder from-v1";
    try {
      await setCode(page, "echo kept-new\n");
      await page.wait(`${idbGet("script.sh")}.then((v) => v === "echo kept-new\\n")`, 8000);
      await page.run(`new Promise((ok) => { const r = indexedDB.open("bash"); r.onsuccess = () => { const tx = r.result.transaction("project", "readwrite"), os = tx.objectStore("project");
        os.put({ text: "echo future\\n", bp: [3] }, "future.sh"); os.put(42, "num.sh"); os.put("echo odd\\n", "-x.sh"); tx.oncomplete = () => { r.result.close(); ok(); }; }; })`);
      await page.run(`localStorage.setItem("bash.v1", JSON.stringify({ files: [{ name: "script.sh", text: "echo typed-in-old-tab\\n" }, { name: "future.sh", text: "echo future\\n" }], cur: 0, bottom: 0 }))`);
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await page.wait(`T.tree().some((e) => e.path === "from-v1/script.sh") && T.looks >= 1`, 8000).catch(async () => { throw new Error("no from-v1/script.sh: " + await page.run("JSON.stringify(T.tree())") + " | " + await state(page)); });
      assert((await state(page)) === FROM, "the page did not say where the old tab's text went: " + await state(page));
      await type(page, `echo "[$(cat from-v1/script.sh)|$(cat script.sh)|$(cat future.sh)]"\r`);
      await shows(page, "[echo typed-in-old-tab|echo kept-new|echo future]");
      assert(!(await page.run(`T.tree().some((e) => ["from-v1/future.sh", "num.sh", "-x.sh"].includes(e.path))`)), "a file equal to the project's or a record of no known shape is in the tree: " + await page.run("JSON.stringify(T.tree())"));
      assert((await page.run(`localStorage.getItem("bash.v1")`)) === null, "version 1's copy is still there");
      assert((await page.run(idbGet("num.sh"))) === 42, "a record of no known shape was deleted");
      // the next load: nothing new, nothing said
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await page.wait(`T.tree().some((e) => e.path === "from-v1/script.sh") && T.looks >= 1`, 8000);
      assert((await state(page)) !== FROM, "the old tab's text was announced again");
      // the visitor changes the copy, then the old tab saves again: the visitor's text stays, the old tab's goes next to it
      await type(page, "echo mine > from-v1/script.sh\r");
      await page.wait(`${idbGet("from-v1/script.sh")}.then((v) => v === "mine\\n")`, 8000);
      await page.run(`localStorage.setItem("bash.v1", JSON.stringify({ files: [{ name: "script.sh", text: "echo typed-in-old-tab\\n" }], cur: 0, bottom: 0 }))`);
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await page.wait(`T.tree().some((e) => e.path === "from-v1/script.sh.2") && T.looks >= 1`, 8000).catch(async () => { throw new Error("no from-v1/script.sh.2: " + await page.run("JSON.stringify(T.tree())") + " | " + await state(page)); });
      await type(page, `echo "[$(cat from-v1/script.sh)|$(cat from-v1/script.sh.2)]"\r`);
      await shows(page, "[mine|echo typed-in-old-tab]");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // files the page never keeps do not spend the 5 MB, and the visitor's own script stays kept
  async budget() {
    const s = await site(), page = await ready(s.url);
    try {
      await setCode(page, "echo my-homework\n");
      await page.wait(`${idbGet("script.sh")}.then((v) => v === "echo my-homework\\n")`, 8000);
      await type(page, "for i in 1 2 3 4 5 6; do head -c 900000 /dev/urandom > a$i.dat; done; echo made-$((2 * 3))\r");
      await shows(page, "made-6");
      await page.wait(`T.tree().filter((e) => /^a\\d\\.dat$/.test(e.path) && e.grey === "binary").length === 6`, 15000)
        .catch(async () => { throw new Error("the six binaries are not all grey as binary: " + await page.run("JSON.stringify(T.tree())")); });
      assert(await page.run(`!T.tree().find((e) => e.path === "script.sh").grey && [...document.querySelectorAll("#tabs .nm")].some((n) => n.textContent === "script.sh")`), "script.sh was pushed out: " + await state(page));
      assert((await page.run(idbGet("script.sh"))) === "echo my-homework\n", "script.sh left the store");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a database that never answers, and a newer page that wants the database: the page works on, in memory, and says so
  async idb() {
    const s = await site(), page = await openPage("about:blank");
    const NOTICE = "This browser does not keep files for this site. Your project lives as long as this tab.";
    let first = null, second = null;
    try {
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "indexedDB.open = function () { return {}; };" });
      await page.send("Page.navigate", { url: s.url });
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 10000).catch(async () => { throw new Error("with a database that never answers the page is not up within 10 s: " + await state(page)); });
      await page.wait(`!document.getElementById("notice").hidden && document.getElementById("notice-text").textContent === ${JSON.stringify(NOTICE)}`, 5000).catch(() => { throw new Error("with a database that never answers the page does not say it keeps nothing"); });
      await page.send("Page.navigate", { url: "about:blank" });      // it lets go of the project's lock: the next tab keeps the project
      first = await page.tab(s.url);
      await first.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      assert(await first.run(`document.getElementById("notice").hidden`), "the tab that keeps the project says something: " + await first.run(`document.getElementById("notice-text").textContent`));
      second = await page.tab(s.url + "robots.txt");
      const ms = await second.run(`new Promise((ok) => { const t0 = performance.now(), r = indexedDB.open("bash", 2); r.onsuccess = () => { r.result.close(); ok(performance.now() - t0); }; r.onerror = () => ok(-1); setTimeout(() => ok(-2), 3000); })`);
      assert(ms >= 0 && ms < 1000, "a newer page did not get the database within 1 s: " + ms);
      await first.wait(`!document.getElementById("notice").hidden && document.getElementById("notice-text").textContent === ${JSON.stringify(NOTICE)}`, 5000).catch(() => { throw new Error("the tab that gave the database away does not say it keeps nothing"); });
      clean(first);
    } finally { await second?.close(); await first?.close(); await page.close(); s.close(); }
  },
  // Open files…: a file of this computer named like a folder of the project is refused (else it breaks the put-back);
  // one named like a file of the project with other text asks first
  async openfiles() {
    const s = await site(), page = await ready(s.url), dir = mkdtempSync(join(tmpdir(), "bash-open-"));
    const give = async (...paths) => {
      const doc = (await page.send("DOM.getDocument", {})).result.root.nodeId;
      const node = (await page.send("DOM.querySelector", { nodeId: doc, selector: "#open-in" })).result.nodeId;
      await page.send("DOM.setFileInputFiles", { nodeId: node, files: paths.map((p) => join(dir, p)) });
    };
    try {
      writeFileSync(join(dir, "lib"), "echo i-am-a-file\n");
      mkdirSync(join(dir, "b")); writeFileSync(join(dir, "b", "script.sh"), "echo from-the-computer\n");
      await type(page, "mkdir lib; echo 'echo in-lib' > lib/a.sh\r");
      await page.wait(`T.tree().some((e) => e.path === "lib/a.sh")`, 8000);
      await give("lib");
      await page.wait(`document.getElementById("state").textContent.includes("lib") || [...document.querySelectorAll("#tabs .nm")].some((n) => n.textContent === "lib")`, 5000);
      const said = await state(page);
      const n = await page.run("T.looks"); await page.wait(`T.looks >= ${n + 1}`, 8000);
      // first what it did to the project: after a reload the folder is put back whole
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await page.wait("T.looks >= 1", 8000);
      await type(page, `echo "[$(cat lib/a.sh)]"\r`); await shows(page, "[echo in-lib]", 8000);
      assert(!(await state(page)).startsWith("Could not put"), "the put-back fails: " + await state(page));
      assert(said === "There already is a folder called lib", "a file named like a folder was not refused: " + said);
      // a file named like a file of the project: asked; Cancel keeps the project's text, the yes replaces it
      const was = await page.run(`document.getElementById("src").value`);
      await give("b/script.sh");
      await page.wait(`document.getElementById("ask").open`, 5000).catch(() => { throw new Error("replacing script.sh was not asked"); });
      assert((await page.run(`document.getElementById("ask-text").textContent`)) === "Replace script.sh?", "the question is " + await page.run(`document.getElementById("ask-text").textContent`));
      await page.run(`document.querySelector("#ask form button.text").click()`);
      await page.wait(`!document.getElementById("ask").open`);
      assert((await page.run(`document.getElementById("src").value`)) === was, "Cancel replaced the project's file");
      await give("b/script.sh");
      await page.wait(`document.getElementById("ask").open`, 5000);
      await click(page, "ask-yes");
      await page.wait(`document.getElementById("src").value === "echo from-the-computer\\n"`, 5000);
      clean(page);
    } finally { await page.close(); s.close(); rmSync(dir, { recursive: true, force: true }); }
  },
  // a part of ~/project that cannot be read: the line says so as long as it holds, also after the visitor typed
  async unreadable() {
    const s = await site(), page = await ready(s.url);
    const UNREADABLE = "~/project cannot be read in the terminal: your files here were kept";
    try {
      await type(page, "mkdir -m 000 d\r");
      await page.wait(`document.getElementById("state").textContent === ${JSON.stringify(UNREADABLE)}`, 8000);
      // typing takes the line away: read in the same turn as the keystroke, before a look can say it again
      const after = await page.run(`(() => { const ta = document.getElementById("src"); ta.value = "echo typed-$((2 + 3))\\n"; ta.dispatchEvent(new Event("input")); return document.getElementById("state").textContent; })()`);
      assert(after !== UNREADABLE, "typing did not take the line away");
      await type(page, "until grep -q typed ~/project/script.sh; do sleep 0.2; done; echo written-$((1 + 1))\r"); await shows(page, "written-2");
      await page.wait(`document.getElementById("state").textContent === ${JSON.stringify(UNREADABLE)}`, 8000);
      await type(page, "chmod 755 d\r");
      await page.wait(`document.getElementById("state").textContent !== ${JSON.stringify(UNREADABLE)} && T.tree().some((e) => e.path === "d" && e.dir)`, 8000);
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a put-back: (a) one that only makes a folder says nothing; (b) one that fails says its own line, and is tried again
  async putback() {
    const s = await site(), page = await ready(s.url);
    try {
      await type(page, "mkdir e lib; echo a > lib/a.sh\r");
      await page.wait(`["e", "lib/a.sh"].every((p) => T.tree().some((e) => e.path === p))`, 8000);
      // (a) the folder made again with everything but the empty folder e
      await type(page, "cp -a ~/project ~/bak && rmdir ~/bak/e && mv ~/project ~/old && mv ~/bak ~/project && echo moved-$((3 * 3))\r");
      await shows(page, "moved-9");
      const n = await page.run("T.looks");
      await page.wait(`T.looks >= ${n + 2}`, 10000);
      assert(!(await state(page)).includes("put back"), "a put-back that wrote no file said so: " + await state(page));
      await type(page, "ls -d ~/project/e && echo e-$((5 * 5))\r"); await shows(page, "e-25");
      // (b) the folder made again with a file where a folder of the project goes
      await type(page, "rm -rf ~/project ~/old; mkdir ~/project; echo f > ~/project/lib; echo fail-$((2 * 4))\r");
      await shows(page, "fail-8");
      await page.wait(`document.getElementById("state").textContent.startsWith("Could not put your files back into ~/project:")`, 8000);
      await type(page, "rm ~/project/lib\r");
      await page.wait(`document.getElementById("state").textContent.includes("your files were put back")`, 8000);
      await type(page, `echo "[b:$(cat ~/project/lib/a.sh)]"\r`); await shows(page, "[b:a]");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a write into the Linux fails: Run does not run the older text, and runs again once the write works
  async runrefuses() {
    const s = await site(), page = await ready(s.url);
    try {
      await setCode(page, "echo ran-$((6 * 7))\n");
      await type(page, "until grep -q ran ~/project/script.sh; do sleep 0.2; done; chmod 444 script.sh; echo locked-$((1 + 1))\r"); await shows(page, "locked-2");
      await setCode(page, "echo ran-$((6 * 8))\n");
      await page.wait(`document.getElementById("state").textContent.startsWith("Could not write script.sh into the Linux:")`, 8000);
      await click(page, "run");
      await page.wait(`document.getElementById("state").textContent === "Could not write script.sh into the Linux: not run"`, 8000);
      assert(!(await page.run("T.screen()")).includes("bash script.sh"), "Run typed the command although the text was not written");
      await type(page, "chmod 644 script.sh; echo open-$((1 + 1))\r"); await shows(page, "open-2");
      await setCode(page, "echo ran-$((6 * 9))\n");
      await click(page, "run");
      await shows(page, "ran-54");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the tree by keyboard: a folder, a file in it, rename, delete
  async treekeys() {
    const s = await site(), page = await ready(s.url);
    try {
      const key = (k) => page.run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true }))`);
      const name = async (text) => { await page.run(`(() => { const i = document.querySelector("#files input"); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`); };
      await click(page, "new-dir"); await name("lib");
      await page.wait(`T.tree().some((e) => e.path === "lib" && e.dir)`, 8000);
      await page.run(`document.querySelector('#files [data-path="lib"]').focus()`);
      await click(page, "new-file"); await name("a.sh");
      await page.wait(`T.tree().some((e) => e.path === "lib/a.sh")`, 8000);
      await type(page, "ls lib\r"); await shows(page, "a.sh");
      await page.run(`document.querySelector('#files [data-path="lib/a.sh"]').focus()`);
      await key("F2"); await name("b c.sh");
      assert((await state(page)).startsWith("A file name has only English letters"), "a name with a space was taken");
      await key("F2"); await name("b.sh");
      await page.wait(`T.tree().some((e) => e.path === "lib/b.sh")`, 8000);
      await key("ArrowLeft"); await key("Delete");
      await page.wait(`document.getElementById("ask").open`); await click(page, "ask-yes");
      await page.wait(`!T.tree().some((e) => e.path.startsWith("lib"))`, 8000);
      await type(page, "ls -d lib\r"); await shows(page, "No such file");
      assert(await page.run(`document.querySelector('#files [role="tree"]') !== null && document.querySelectorAll('#files [role="treeitem"][tabindex="0"]').length === 1`), "the tree is not one tab stop");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // working in the tree keeps the keyboard and the visitor's text: (a) the focus after Enter and after a look,
  // (b) a rename carries text not written yet, (d) a rename onto a name that is there changes nothing,
  // (c) a deleted folder with an open tab and unwritten text in it stays deleted; a closed folder stays closed
  async treework() {
    const s = await site(), page = await ready(s.url);
    try {
      const key = (k) => page.run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true }))`);
      const name = async (text) => { await page.run(`(() => { const i = document.querySelector("#files input"); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`); };
      const focus = (p) => page.run(`document.querySelector('#files [data-path="${p}"]').focus()`);
      const focused = () => page.run(`document.activeElement.closest('#files [role="tree"]') ? document.activeElement.dataset.path : "(not in the tree)"`);
      const oneStop = () => page.run(`document.querySelectorAll('#files [role="treeitem"][tabindex="0"]').length === 1`);
      const has = (p) => page.run(`T.tree().some((e) => e.path === ${JSON.stringify(p)})`);
      const src = () => page.run(`document.getElementById("src").value`);
      const tabs = () => page.run(`[...document.querySelectorAll("#tabs .nm")].map((t) => t.textContent)`);
      await type(page, "mkdir d k; echo one > d/x.txt; echo in > k/in.txt; echo two > y.txt\r");
      await page.wait(`["d/x.txt", "k/in.txt", "y.txt"].every((p) => T.tree().some((e) => e.path === p))`, 8000);
      // (a)
      await focus("y.txt"); await key("Enter");
      await page.wait(`document.getElementById("src").value === "two\\n"`);
      assert((await focused()) === "y.txt" && (await oneStop()), "after Enter the keyboard is not on the row: " + await focused());
      await type(page, "touch z.txt\r");
      await page.wait(`T.tree().some((e) => e.path === "z.txt")`, 8000);
      assert((await focused()) === "y.txt" && (await oneStop()), "a look took the keyboard from the row: " + await focused());
      await key("ArrowDown"); assert((await focused()) === "z.txt", "ArrowDown did not go to the next row");
      await key("Home"); assert((await focused()) === "d", "Home did not go to the first row");
      // a closed folder: its files are not shown, and it stays closed after a reload (below)
      await focus("k"); await key("ArrowLeft");
      await page.wait(`!T.tree().some((e) => e.path === "k/in.txt")`);
      assert(await page.run(`document.querySelector('#files [data-path="k"]').getAttribute("aria-expanded") === "false" && JSON.parse(localStorage.getItem("bash.v2")).closed.includes("k")`), "the closed folder is not said or not kept");
      // (b)
      await page.run("T.hold(true)");
      await setCode(page, "typed\n");
      await focus("y.txt"); await key("F2"); await name("w.txt");
      await page.wait(`T.tree().some((e) => e.path === "w.txt") && !T.tree().some((e) => e.path === "y.txt")`, 8000);
      assert((await focused()) === "w.txt", "after a rename the keyboard is not on the renamed row: " + await focused());
      assert((await tabs()).includes("w.txt") && !(await tabs()).includes("y.txt") && (await src()) === "typed\n", "the tab did not follow the rename");
      await type(page, `echo "[b:$(cat w.txt)]"\r`); await shows(page, "[b:typed]");
      await page.run("T.hold(false)");
      // (d)
      await key("F2"); await name("z.txt");
      await page.wait(`document.getElementById("state").textContent === "There already is a file called z.txt"`, 8000);
      assert((await has("w.txt")) && (await has("z.txt")) && (await tabs()).includes("w.txt") && (await src()) === "typed\n", "a refused rename changed something");
      assert((await focused()) === "w.txt", "after a refused rename the keyboard is not on the row: " + await focused());
      await type(page, `echo "[d:$(cat w.txt)|$(cat z.txt)]"\r`); await shows(page, "[d:typed|]");
      // (c)
      await page.run(`document.querySelector('#files [data-path="d/x.txt"]').click()`);
      await page.wait(`document.getElementById("src").value === "one\\n"`);
      await page.run("T.hold(true)");
      await setCode(page, "late\n");      // typed, not written: it must not bring the folder back
      await focus("d"); await key("Delete");
      await page.wait(`document.getElementById("ask").open`);
      assert((await page.run(`document.getElementById("ask-text").textContent`)) === "Delete the folder d and everything in it?", "the question is not the folder's");
      await click(page, "ask-yes");
      await page.wait(`!T.tree().some((e) => e.path === "d" || e.path.startsWith("d/"))`, 8000);
      await page.run("T.hold(false)");
      assert(!(await tabs()).includes("d/x.txt"), "the tab of a deleted file is still open");
      assert((await focused()) !== "(not in the tree)" && (await oneStop()), "after the delete the keyboard left the tree");
      const n = await page.run("T.looks");
      await page.wait(`T.looks >= ${n + 2}`, 15000);
      assert(!(await has("d")), "the deleted folder came back after two looks");
      await type(page, "ls -d d\r"); await shows(page, "cannot access 'd': No such file");
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await page.wait(`T.tree().some((e) => e.path === "w.txt") && T.looks >= 1`, 8000);
      assert(!(await has("d")) && (await has("k")) && !(await has("k/in.txt")), "after a reload: the deleted folder is back, or the closed one is open: " + await page.run("JSON.stringify(T.tree())"));
      await type(page, `ls -d ~/project/d; echo "[r:$(cat ~/project/w.txt)]"\r`); await shows(page, "[r:typed]");
      assert((await page.run("T.screen()")).includes("cannot access '/home/user/project/d': No such file"), "the deleted folder is back in the Linux after a reload");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the tree on folders and odd names: (c) a name the page cannot handle is text, never markup, and only the terminal
  // acts on it; (a) a folder renamed with typed text inside; (n) names with a / or too long are refused with their rule;
  // (d) Escape keeps the old name; (e) a rename the Linux refuses changes nothing; (b) a folder with a dirty and a clean
  // file, and a plain file, deleted: no stored copy comes back. The question opens on Cancel; the keyboard stays.
  async treefolder() {
    const s = await site(), page = await ready(s.url);
    try {
      const key = (k, more = {}) => page.run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true, ...${JSON.stringify(more)} }))`);
      const enter = async () => { for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }); };
      const name = (text, k = "Enter") => page.run(`(() => { const i = document.querySelector("#files input"); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true })); })()`);
      const focus = (p) => page.run(`[...document.querySelectorAll('#files [role="treeitem"]')].find((r) => r.dataset.path === ${JSON.stringify(p)}).focus()`);
      const row = (p) => `[...document.querySelectorAll('#files [role="treeitem"]')].find((r) => r.dataset.path === ${JSON.stringify(p)})`;
      const has = (p) => page.run(`T.tree().some((e) => e.path === ${JSON.stringify(p)})`);
      const tabs = () => page.run(`[...document.querySelectorAll("#tabs .nm")].map((t) => t.textContent)`);
      const active = () => page.run(`(() => { const a = document.activeElement; return a.getAttribute("role") === "treeitem" ? "row " + a.dataset.path : a.classList.contains("tab") ? "tab " + a.querySelector(".nm").textContent : a.id || a.tagName; })()`);
      const stored = () => page.run(`new Promise((ok, bad) => { const r = indexedDB.open("bash", 1); r.onerror = bad; r.onsuccess = () => { const q = r.result.transaction("project").objectStore("project").getAllKeys(); q.onsuccess = () => { r.result.close(); ok(q.result); }; q.onerror = bad; }; })`);
      const ODD = ['x<b>"y.txt', "q&amp;.sh"], RTL = "r‮ev.txt";
      await type(page, `mkdir -p a/b; echo x > a/b/f.sh; echo y > a/b/g.sh; echo z > plain.txt; touch 'x<b>"y.txt'; touch -- 'q&amp;.sh'; touch "$(printf 'r\\342\\200\\256ev.txt')"\r`);
      await page.wait(`${JSON.stringify([...ODD, RTL, "a/b/g.sh", "plain.txt"])}.every((p) => T.tree().some((e) => e.path === p))`, 8000);
      // (c)
      for (const p of ODD) assert(await page.run(`${row(p)}.querySelector(".nm").textContent === ${JSON.stringify(p)} && ${row(p)}.dataset.grey === "name"`), "the odd name is not shown as text: " + p);
      assert(await page.run(`document.querySelector('#files [role="tree"] b') === null && !document.querySelector('#files [role="tree"]').innerHTML.includes("<b>")`), "a name became markup in the tree");
      assert(await page.run(`!${row(RTL)}.querySelector(".nm").textContent.includes("\\u202e") && ${row(RTL)}.querySelector(".nm").textContent.includes("\\ufffd")`), "a control character of a name is shown as it is");
      assert(await page.run(`${row("plain.txt")}.getAttribute("aria-keyshortcuts") === "F2 Delete"`), "the row does not announce its keys");
      for (const p of [...ODD, RTL]) {
        for (const how of ["F2", "Delete", "rename", "remove"]) {
          await page.run(`document.getElementById("state").textContent = ""`);
          if (how === "F2" || how === "Delete") { await focus(p); await key(how); } else await page.run(`${row(p)}.querySelector('[data-act="${how}"]').click()`);
          const said = await state(page);
          assert(said.includes("can only be renamed or deleted in the terminal") && !said.includes("‮"), `${how} on ${p} did not say the terminal's line, made safe: ` + said);
          assert(await page.run(`!document.querySelector("#files input") && !document.getElementById("ask").open`), `${how} on ${p} started a rename or a delete`);
        }
      }
      await type(page, `echo "[odd:$(ls x* q* r* | wc -l)]"\r`); await shows(page, "[odd:3]");
      // a grey folder chosen, New file: the line that refuses names the folder made safe
      const RTLDIR = "f‮d";
      await type(page, `mkdir "$(printf 'f\\342\\200\\256d')"; echo dir-$((4 + 4))\r`); await shows(page, "dir-8");
      await page.wait(`T.tree().some((e) => e.path === ${JSON.stringify(RTLDIR)} && e.dir)`, 8000);
      // chosen as a visitor's click chooses it (this headless window has no focus, so .focus() alone fires no focusin)
      await page.run(`${row(RTLDIR)}.focus(); ${row(RTLDIR)}.dispatchEvent(new FocusEvent("focusin", { bubbles: true })); document.getElementById("state").textContent = ""`);
      await click(page, "new-file");
      assert(await page.run(`(() => { const t = document.getElementById("state").textContent; return t.startsWith("Nothing can be made in") && t.includes("\\ufffd") && !t.includes("\\u202e"); })()`), "New file in an odd folder said: " + await state(page));
      // (a)
      await page.run(`${row("a/b/f.sh")}.click()`);
      await page.wait(`document.getElementById("src").value === "x\\n"`);
      await page.run("T.hold(true)");
      await setCode(page, "typed\n");
      await focus("a"); await key("F2"); await name("c");
      await page.wait(`T.tree().some((e) => e.path === "c/b/f.sh") && !T.tree().some((e) => e.path === "a")`, 8000);
      assert((await tabs()).includes("c/b/f.sh") && !(await tabs()).includes("a/b/f.sh"), "the tab did not follow the folder's rename: " + await tabs());
      assert((await page.run(`document.getElementById("src").value`)) === "typed\n", "the typed text left the editor");
      await page.run("T.hold(false)");
      await type(page, `echo "[a:$(cat c/b/f.sh)]"\r`); await shows(page, "[a:typed]");
      // and after a reload: the renamed folder with the typed text, the old one gone
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await page.wait(`T.tree().some((e) => e.path === "c/b/f.sh") && T.looks >= 1`, 8000);
      assert(!(await has("a")) && !(await has("a/b/f.sh")), "the folder's old name is back after a reload");
      await type(page, `echo "[ra:$(cat c/b/f.sh)]"; ls -d a\r`); await shows(page, "[ra:typed]"); await shows(page, "cannot access 'a': No such file");
      // (n), (d)
      await focus("c/b/g.sh"); await key("F2"); await name("sub/x.sh");
      assert((await state(page)).startsWith("A name has no /"), "a name with a / was not refused with its rule: " + await state(page));
      await focus("c/b/g.sh"); await key("F2"); await name("n".repeat(65) + ".sh");
      assert((await state(page)).includes("at most 64 characters"), "a long name was not refused with its rule: " + await state(page));
      await focus("c/b/g.sh"); await key("F2"); await name("zzz.sh", "Escape");
      await page.wait(`T.looks >= ${(await page.run("T.looks")) + 1}`, 8000);
      assert((await has("c/b/g.sh")) && !(await has("c/b/zzz.sh")), "Escape did not keep the old name");
      // the window loses the focus while a name is asked: the half-typed name waits; back in the window, leaving the field takes it
      await focus("plain.txt"); await key("F2");
      await page.run(`(() => { const i = document.querySelector("#files input"); i.value = "p2.txt"; document.hasFocus = () => false; i.dispatchEvent(new Event("blur")); })()`);
      await sleep(300);
      assert(await page.run(`document.querySelector("#files input")?.value === "p2.txt"`) && (await has("plain.txt")) && !(await has("p2.txt")), "a blur while the window had no focus took the name");
      // (this headless window never has the focus: hasFocus says yes by hand)
      await page.run(`(() => { document.hasFocus = () => true; document.querySelector("#files input").dispatchEvent(new Event("blur")); delete document.hasFocus; })()`);
      await page.wait(`T.tree().some((e) => e.path === "p2.txt") && !T.tree().some((e) => e.path === "plain.txt")`, 8000);
      await focus("p2.txt"); await key("F2"); await name("plain.txt");
      await page.wait(`T.tree().some((e) => e.path === "plain.txt")`, 8000);
      // (e) the Linux refuses: the page's records stay as they were
      await page.run(`${row("c/b/g.sh")}.click()`);
      await page.wait(`document.getElementById("src").value === "y\\n"`);
      await type(page, "chmod 555 c/b; echo locked-$((2 + 2))\r"); await shows(page, "locked-4");
      await focus("c/b/g.sh"); await key("F2"); await name("h.sh");
      await page.wait(`document.getElementById("state").textContent.startsWith("Could not rename c/b/g.sh")`, 8000);
      await page.run(`${row("c/b/f.sh")}.click()`);      // the tabs and the tree drawn again from the page's records, before a look
      assert((await has("c/b/g.sh")) && !(await has("c/b/h.sh")), "a refused rename changed the tree");
      assert((await tabs()).includes("c/b/g.sh") && !(await tabs()).includes("c/b/h.sh"), "a refused rename changed the tabs");
      const s1 = await stored();
      assert(s1.includes("c/b/g.sh") && !s1.includes("c/b/h.sh"), "a refused rename changed the stored copies: " + s1);
      await type(page, "chmod 755 c/b; echo open-$((2 + 2))\r"); await shows(page, "open-4");
      await page.run(`${row("c/b/g.sh")}.click()`);
      await page.wait(`document.querySelector("#tabs .on .nm").textContent === "c/b/g.sh"`);
      // a tab's rename asks for the name alone, and it and a tab's × leave the keyboard on the open tab
      await page.run(`document.querySelector("#tabs .on").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
      assert((await page.run(`document.querySelector("#tabs .rn").value`)) === "g.sh", "the tab's rename does not ask for the name alone");
      await page.run(`(() => { const i = document.querySelector("#tabs .rn"); i.value = "g2.sh"; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`);
      await page.wait(`T.tree().some((e) => e.path === "c/b/g2.sh")`, 8000).catch(async (e) => {      // what the page was doing: a refused rename, or one that did not end
        throw new Error(e.message + "\n" + await page.run(`JSON.stringify({ state: document.getElementById("state").textContent, tabs: [...document.querySelectorAll("#tabs .nm")].map((n) => n.textContent),
          tree: T.tree().map((x) => x.path), editing: document.querySelectorAll(".rn").length })`));
      });
      assert((await active()) === "tab c/b/g2.sh", "after a tab's rename the keyboard is on " + await active());
      // the one rename refuses another folder, whoever asks it
      await page.run(`document.querySelector("#tabs .on").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
      await page.run(`(() => { const i = document.querySelector("#tabs .rn"); i.value = "sub/x.sh"; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`);
      await page.wait(`document.getElementById("state").textContent.startsWith("A name has no /")`, 8000).catch(async () => { throw new Error("a tab's rename to sub/x.sh said: " + await state(page)); });
      assert((await has("c/b/g2.sh")) && !(await has("c/b/sub/x.sh")) && !(await has("c/b/sub")), "a tab's rename moved the file into another folder");
      await page.run(`document.querySelector('#tabs .on .tx').focus(); document.querySelector('#tabs .on .tx').click()`);
      assert((await active()).startsWith("tab "), "after a tab's × the keyboard is on " + await active());
      // (b) the question opens on Cancel; Enter there deletes nothing
      await page.run(`${row("c/b/f.sh")}.click()`);
      await page.wait(`document.getElementById("src").value === "typed\\n"`);
      await page.run("T.hold(true)");
      await setCode(page, "late\n");
      await focus("c"); await key("Delete");
      await page.wait(`document.getElementById("ask").open`);
      assert(await page.run(`document.activeElement.value === "" && document.activeElement.textContent === "Cancel"`), "the question does not open on Cancel");
      await enter();
      await page.wait(`!document.getElementById("ask").open`);
      assert((await has("c")) && (await has("c/b/f.sh")), "Enter on the question deleted the folder");
      // asked again; a look redraws the list while the question is open: afterwards a row has the keyboard
      await focus("c"); await key("Delete");
      await page.wait(`document.getElementById("ask").open`);
      await type(page, "touch w.txt\r");
      await page.wait(`T.tree().some((e) => e.path === "w.txt")`, 8000);
      await click(page, "ask-yes");
      await page.wait(`!T.tree().some((e) => e.path === "c" || e.path.startsWith("c/"))`, 8000);
      await page.run("T.hold(false)");
      assert((await active()).startsWith("row "), "after the delete the keyboard is on " + await active());
      // a plain file: Backspace alone does nothing, Cmd+Backspace asks
      await focus("plain.txt"); await key("Backspace");
      assert(!(await page.run(`document.getElementById("ask").open`)), "a plain Backspace asked to delete");
      await key("Backspace", { metaKey: true });
      await page.wait(`document.getElementById("ask").open`);
      // the question by keyboard: Shift+Tab from Cancel to the yes, then Enter
      for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
      assert((await page.run("document.activeElement.id")) === "ask-yes", "Shift+Tab on the question is not on its yes: " + await active());
      await enter();
      await page.wait(`!T.tree().some((e) => e.path === "plain.txt")`, 8000);
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await page.wait(`T.tree().some((e) => e.path === "w.txt") && T.looks >= 1`, 8000);
      const gone = ["c", "c/b", "c/b/f.sh", "c/b/g.sh", "c/b/g2.sh", "a", "a/b/f.sh", "plain.txt"], after = await stored();
      assert(!gone.some((p) => after.includes(p)), "a stored copy came back: " + after);
      for (const p of gone) assert(!(await has(p)), p + " is back in the tree after a reload");
      await type(page, "ls -d c a plain.txt\r"); await shows(page, "cannot access 'plain.txt': No such file");
      assert((await page.run("T.screen()")).includes("cannot access 'c': No such file"), "the deleted folder is back in the Linux");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // look B: the band wears Debian's colour, the fonts are the site's own, nothing comes from anywhere else
  async lookb() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    try {
      assert((await page.run(`document.documentElement.dataset.look + " " + document.documentElement.dataset.distro`)) === "b debian", "not look b on debian");
      assert((await page.run("T.look")) === "b", "T.look is not b");
      assert((await page.run(`getComputedStyle(document.querySelector("header")).backgroundColor`)) === "rgb(123, 10, 50)", "the band is not Debian's");
      await page.run("document.fonts.ready");
      for (const f of ['800 26px "Bricolage Grotesque"', '500 14px "Instrument Sans"', '400 14px "DM Mono"']) assert(await page.run(`document.fonts.check(${JSON.stringify(f)})`), "font not loaded: " + f);
      // check() also says yes for a family the page does not have at all: the faces themselves must be loaded
      const loaded = await page.run(`[...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, "") + " " + f.weight).join(", ")`);
      for (const f of ["Bricolage Grotesque 800", "Instrument Sans 500", "DM Mono 400"]) assert(loaded.includes(f), `${f} is not loaded (loaded: ${loaded})`);
      await ownOrigin(page);
      assert(await page.run(`document.getElementById("theme-btn") === null`), "the light/dark button is still there");
      assert((await page.run(`T.term.options.theme.background`)).toLowerCase() === "#211a23", "the terminal does not have Debian's background");
      await page.shot(shots + "look-b.png");
      await page.size(1440, 900);      // the window's 1440 px leave the page less; the label shows from 1440 px
      await page.wait(`document.documentElement.clientWidth === 1440`);
      const labels = await page.run(labelRatios);
      assert(labels.split(", ").every((l) => +l.split(" ")[1] >= 4.5 && !l.includes("not shown")), "the package manager's label on a button that is not pressed is under 4.5:1 (or not shown at 1440 px): " + labels);
      await page.send("Emulation.clearDeviceMetricsOverride");
      // in forced colours (a contrast theme of the system) the chosen distro is marked by more than its weight
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
      await page.wait(`matchMedia("(forced-colors: active)").matches`, 5000);
      // a pixel of each button's background, as drawn (the computed style still holds the author's colours)
      const pixel = async (d) => { const r = JSON.parse(await page.run(`JSON.stringify(document.querySelector('#distros [data-d="${d}"]').getBoundingClientRect())`));
        return (await page.send("Page.captureScreenshot", { format: "png", clip: { x: r.left + 6, y: r.top + r.height / 2, width: 1, height: 1, scale: 1 } })).result.data; };
      assert((await pixel("debian")) !== (await pixel("ubuntu")), "in forced colours the chosen distro's button looks like the others");
      await page.send("Emulation.setEmulatedMedia", { features: [] });
      // Run's name is Run (F9 is its shortcut, not part of its name)
      const doc = (await page.send("DOM.getDocument", {})).result.root.nodeId;
      const run = (await page.send("DOM.querySelector", { nodeId: doc, selector: "#run" })).result.nodeId;
      const ax = (await page.send("Accessibility.getPartialAXTree", { nodeId: run, fetchRelatives: false })).result.nodes[0];
      assert(ax.name.value === "Run" && (await page.run(`document.getElementById("run").getAttribute("aria-keyshortcuts")`)) === "F9", "Run's accessible name is " + JSON.stringify(ax.name.value));
      assert((await page.run(statusLines)) === 2, "a long status line does not take two lines");
      assert((await page.run(`document.querySelector("#tabs .tx").getBoundingClientRect().height`)) >= 24, "a tab's × is under 24 px (Lighthouse: target-size)");
      // between the phone's layout and 1000 px the band has little room left for the status
      await page.size(900, 800);
      await page.wait(`document.documentElement.clientWidth === 900`);
      assert((await page.run(statusLines)) === 2, "at 900 px a long status line does not take two lines in the band");
      assert(await page.run(longestWhole), "at 900 px the longest message is cut");
      const jump = await page.run(noJump);
      assert(jump === true, "at 900 px a two-line status moves the editor: " + jump);
      await page.send("Emulation.clearDeviceMetricsOverride");
      await page.wait(`document.documentElement.clientWidth > 1000`);
      const ratio = await termRatio(page);
      assert(ratio >= 4.5, "a folder's colour in the terminal is under 4.5:1: " + ratio.toFixed(2));
      // another distro's colours reach the terminal, and back
      await page.run(`document.documentElement.dataset.distro = "fedora"`);
      await page.wait(`T.term.options.theme.background.toLowerCase() === "#101b2e"`, 3000).catch(() => { throw new Error("the terminal did not get Fedora's background"); });
      await page.run(`document.documentElement.dataset.distro = "debian"`);
      await page.wait(`T.term.options.theme.background.toLowerCase() === "#211a23"`, 3000).catch(() => { throw new Error("the terminal did not get Debian's background back"); });
      // Latin Extended: fetched only when such a letter shows, from the site itself
      const ext = `performance.getEntriesByType("resource").filter((r) => /latin-ext/.test(r.name))`;
      assert((await page.run(`${ext}.length`)) === 0, "a Latin Extended file was fetched with no such letter on the page");
      await setCode(page, "echo 'œuvre ı'\n"); await page.run(painted);
      assert(await page.run(noExt), "œ and ı (in both ranges) brought a Latin Extended file");
      await setCode(page, "echo 'árvíztűrő tükörfúrógép'\n");
      await page.wait(`${ext}.some((r) => /dm-mono-latin-ext-400/.test(r.name))`, 10000).catch(() => { throw new Error("ő did not bring DM Mono's Latin Extended file"); });
      // every face, loaded by hand: loaded, and from the site itself
      await page.run("Promise.all([...document.fonts].map((f) => f.load()))");
      assert(await page.run(`[...document.fonts].every((f) => f.status === "loaded")`), "a face did not load: " + await page.run(`[...document.fonts].filter((f) => f.status !== "loaded").map((f) => f.family + " " + f.weight).join(", ")`));
      for (const f of ["bricolage-grotesque-latin-800", "instrument-sans-latin-400", "instrument-sans-latin-500", "instrument-sans-latin-600", "dm-mono-latin-400", "dm-mono-latin-500"]) {
        assert(await page.run(`performance.getEntriesByType("resource").some((r) => r.name.includes(${JSON.stringify(`/fonts/${f}-normal.woff2`)}))`), f + " was not fetched");
      }
      await ownOrigin(page);
      // a stored look the page does not know is B; storage that throws is B, and the look still switches for the visit
      await page.run(`localStorage.setItem("bash.look", "zz"); location.reload()`);
      await page.wait("window.T && T.ready", 90000);
      assert((await page.run("T.look")) === "b", "an unknown stored look did not give B");
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(window, "localStorage", { get() { throw new DOMException("no storage here", "SecurityError"); } })` });
      await page.run("location.reload()");
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      assert((await page.run("T.look")) === "b", "with storage that throws the look is not B");
      await page.run(`setLook("a")`);
      assert((await page.run("T.look")) === "a", "with storage that throws the look does not switch");
      clean(page);
      return "labels " + labels;
    } finally { await page.close(); s.close(); }
  },
  // Settings switches to Tiles at once, the choice survives a reload, and A's fonts were not fetched before
  async looka() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    const key = async (k, code) => { for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }); };
    const loaded = () => page.run(`[...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, "") + " " + f.weight).join(", ")`);
    try {
      assert(!(await page.run(`performance.getEntriesByType("resource").some((r) => /fonts-a\\.css|martian|spline/i.test(r.name))`)), "A's fonts were fetched under look B");
      // a program waits in the terminal while the look changes: its text and the program stay
      await type(page, "echo before-$((6 * 7)); read x; echo got-$x\r"); await shows(page, "before-42");
      await click(page, "settings-btn");
      assert(await page.run(`document.getElementById("settings").open && document.querySelector('#settings input[value="b"]').checked`), "Settings did not open on the look in use");
      assert(await page.run(`document.activeElement === document.querySelector('#settings input[value="b"]')`), "Settings did not open with the keyboard on the look in use: " + await page.run("document.activeElement.value || document.activeElement.tagName"));
      await page.run(`document.querySelector('#settings input[value="a"]').click()`);
      assert((await page.run("T.look")) === "a", "the look did not change at once");
      assert((await page.run(`getComputedStyle(document.body).backgroundColor`)) === "rgb(11, 34, 40)", "not the Tiles background");
      await page.run("document.fonts.ready");
      assert(await page.run(`document.fonts.check('600 11px "Martian Mono"')`), "Tiles' font is not loaded");
      // check() also says yes for a family the page does not have: the faces must be loaded
      await page.wait(`(${JSON.stringify(["Martian Mono 600", "Spline Sans Mono 400"])}).every((f) => [...document.fonts].some((x) => x.status === "loaded" && x.family.replace(/"/g, "") + " " + x.weight === f))`, 10000)
        .catch(async () => { throw new Error("Tiles' faces are not loaded: " + await loaded()); });
      await page.wait(`T.term.options.fontFamily.includes("Spline Sans Mono") && ${cellOk}`, 10000).catch(() => { throw new Error("the terminal's font or the editor's cell did not follow the look"); });
      assert((await page.run(`T.term.options.theme.background`)).toLowerCase() === "#10323a", "the terminal does not have the Tiles' background");
      assert((await page.run(`document.querySelector('meta[name="theme-color"]').content`)).toLowerCase() === "#133740", "the browser's bar does not have the Tiles' colour");
      // Latin Extended in A as in B: fetched only when such a letter shows, the text's font and the bar's
      const ext = (f) => page.run(`performance.getEntriesByType("resource").some((r) => /${f}-latin-ext-400/.test(r.name))`);
      assert(!(await ext("spline-sans-mono")) && !(await ext("martian-mono")), "a Latin Extended file of A was fetched with no such letter on the page");
      await setCode(page, "echo 'œuvre ı'\n"); await page.run(painted);
      assert(await page.run(noExt), "œ and ı (in both ranges) brought a Latin Extended file of A");
      await setCode(page, "echo 'árvíztűrő tükörfúrógép'\n");
      await page.wait(`performance.getEntriesByType("resource").some((r) => /spline-sans-mono-latin-ext-400/.test(r.name))`, 10000).catch(() => { throw new Error("ő did not bring Spline Sans Mono's Latin Extended file"); });
      await page.run(`document.getElementById("state").textContent = "tűrő.txt is not kept"`);
      await page.wait(`performance.getEntriesByType("resource").some((r) => /martian-mono-latin-ext-400/.test(r.name))`, 10000).catch(() => { throw new Error("ő in the bar did not bring Martian Mono's Latin Extended file"); });
      await ownOrigin(page);
      const box = (id) => page.run(`JSON.stringify(document.getElementById(${JSON.stringify(id)}).getBoundingClientRect())`).then(JSON.parse);
      // the editor's box, not the textarea: that is as wide as the longest line, and scrolls in the box
      const [f, e, t] = [await box("files"), await box("ed"), await box("term")];
      assert(f.right <= e.left && e.right <= t.left, "the three tiles are not side by side");
      assert((await page.run("T.screen()")).includes("before-42"), "the terminal's text is gone after the switch");
      // Escape closes the window, and the keyboard is back on the Settings button
      await key("Escape", 27);
      await page.wait(`!document.getElementById("settings").open`);
      // the close event comes a task after the closing
      await page.wait(`document.activeElement.id === "settings-btn"`, 2000).catch(async () => { throw new Error("after Escape the keyboard is not on Settings: " + await page.run("document.activeElement.id || document.activeElement.tagName")); });
      await page.shot(shots + "look-a.png");
      // the tab's × under the pointer stays readable; a key of the bar, a caption's button and a tool are where a click lands;
      // the tools on the editor's bottom border leave its scrollbar free
      const x = JSON.parse(await page.run(`JSON.stringify(document.querySelector("#tabs .on .tx").getBoundingClientRect())`));
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x.left + x.width / 2, y: x.top + x.height / 2 });
      await page.wait(`document.querySelector("#tabs .on .tx").matches(":hover")`, 5000);
      const hover = await page.run(ratioOf("#tabs .on .tx"));
      assert(hover >= 4.5, "the tab's × under the pointer is " + hover.toFixed(2) + ":1");
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
      for (const id of ["run", "new-file", "save-btn"]) assert(await onTop(page, id), id + " is covered: a click there does not reach it");
      assert(await page.run(`document.querySelector(".tools").getBoundingClientRect().top >= document.getElementById("ed").getBoundingClientRect().bottom - 0.5`), "the editor's tools sit over its scrollbar");
      await type(page, "zz\r"); await shows(page, "got-zz");
      // as in B: a long status takes two lines of the bar, a program's colours stand at 4.5:1 on the tile
      assert((await page.run(statusLines)) === 2, "a long status line does not take two lines in the bar");
      const ratio = await termRatio(page);
      assert(ratio >= 4.5, "a folder's colour in the terminal is under 4.5:1 in Tiles: " + ratio.toFixed(2));
      await type(page, "echo got-zz\r"); await shows(page, "got-zz");
      // and back to B: its background, the terminal's colours and font, the text still there
      await click(page, "settings-btn");
      assert(await page.run(`document.activeElement === document.querySelector('#settings input[value="a"]') && document.activeElement.checked`), "Settings did not open with the keyboard on Tiles, the look in use");
      await page.run(`document.querySelector('#settings input[value="b"]').click()`);
      assert((await page.run(`getComputedStyle(document.body).backgroundColor`)) !== "rgb(11, 34, 40)" && (await page.run(`getComputedStyle(document.querySelector("header")).backgroundColor`)) === "rgb(123, 10, 50)", "B's colours did not come back");
      assert((await page.run(`T.term.options.theme.background`)).toLowerCase() === "#211a23", "the terminal did not get B's background back");
      assert((await page.run(`document.querySelector('meta[name="theme-color"]').content`)).toLowerCase() === "#7b0a32", "the browser's bar did not get B's colour back");
      await page.wait(`T.term.options.fontFamily.includes("DM Mono") && ${cellOk}`, 10000).catch(() => { throw new Error("the terminal's font or the editor's cell did not come back to B's"); });
      assert((await page.run("T.screen()")).includes("got-zz"), "the terminal's text is gone after the switch back");
      await page.run(`document.querySelector('#settings input[value="a"]').click()`);
      await page.run(`document.querySelector('#settings form button').click()`);
      assert(!(await page.run(`document.getElementById("settings").open`)), "Close did not close Settings");
      await page.run("location.reload()");
      await page.wait("window.T && T.ready", 90000);
      assert((await page.run("T.look")) === "a", "the choice did not survive a reload");
      await click(page, "run"); await shows(page, "bash script.sh");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a font request that hangs keeps the terminal closed for at most 3 s; when the font comes at last, the terminal
  // measures its cells again; under reduced motion its cursor does not blink
  async slowfont() {
    const s = await site(), page = await openPage("about:blank");
    const held = [];
    page.ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (d.method === "Fetch.requestPaused") held.push(d.params.requestId); });
    const dmLoaded = `[...document.fonts].some((f) => f.family.includes("DM Mono") && f.weight === "400" && f.status === "loaded")`;
    // the terminal's cell against one cell of DM Mono 400, measured now
    const cellOff = `(() => { const p = document.createElement("span"); p.style.cssText = "position: absolute; white-space: pre; font: 400 " + T.term.options.fontSize + "px 'DM Mono'"; p.textContent = "W".repeat(50); document.body.append(p);
      const w = p.getBoundingClientRect().width / 50; p.remove(); return Math.abs(T.term._core._charSizeService.width - w); })()`;
    try {
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await page.send("Fetch.enable", { patterns: [{ urlPattern: "*dm-mono-latin-400-normal.woff2*" }] });      // held until the end
      await page.send("Page.navigate", { url: s.url });
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000).catch(() => { throw new Error("the terminal did not open while a font request hung"); });
      assert(!(await page.run(dmLoaded)), "the font came: this run proves nothing");
      const [started, opened] = await page.run("T.startup");
      assert(opened - started < 5000, `the terminal opened ${((opened - started) / 1000).toFixed(1)} s after it was started`);
      assert((await page.run("T.term.options.cursorBlink")) === false, "the cursor blinks under reduced motion");
      // the font comes late: the cells are measured again in it
      assert((await page.run(cellOff)) > 0.05, "the fallback font's cell is DM Mono's: this run proves nothing");
      for (const requestId of held) await page.send("Fetch.continueRequest", { requestId });
      await page.wait(dmLoaded, 10000);
      await page.wait(`${cellOff} < 0.05`, 5000).catch(async () => { throw new Error("the late font did not reach the terminal's cells: off by " + await page.run(cellOff)); });
      await click(page, "run"); await shows(page, "bash script.sh");
    } finally { await page.close(); s.close(); }
  },
  // Debug, steps, look-back, a breakpoint in a copy of the shell, Stop, in look B; the first stop lists only the
  // script's own variables
  async debug() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    try {
      await setCode(page, "#!/bin/bash\ntotal=0\nfor n in 1 2 3; do\n  total=$((total + n))\ndone\nprintf 'a\\nb\\n' | while read -r line; do\n  last=$line\ndone\necho \"total=$total\"\n");
      await click(page, "debug");
      await shows(page, "debug script.sh");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 2`, 30000);
      assert(await page.run(`document.getElementById("src").readOnly`), "the editor can be typed in during the session");
      assert((await state(page)) === "Debugging script.sh. The editor is read-only until it ends", "the status line does not say the editor is read-only: " + await state(page));
      // the first stop: only what the script set (nothing yet), none of bash's own; the same when looked back at
      const first = await dbgView(page);
      assert(!first.rows.some((r) => ["BASH", "BASHOPTS", "SHELLOPTS", "BASH_VERSINFO"].includes(r.name)), "the first stop lists bash's own variables: " + first.rows.map((r) => r.name));
      // a header cell only where a name is: the row that says there is none yet has plain cells
      assert(await page.run(`document.getElementById("dbg-vars").textContent.includes("none of the script's own yet") && !document.querySelector("#dbg-vars th")`), "the row without a name has a header cell: " + await page.run(`document.getElementById("dbg-vars").innerHTML`));
      for (let i = 0; i < 3; i++) { const at = (await dbgView(page)).count; await click(page, "dbg-next"); await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().count === ${at + 1}`, 15000); }
      let d = await dbgView(page);      // 2 → 3 → 4 → 3
      const total = (v) => v.rows.find((r) => r.name === "total");
      assert(d.line === 3 && total(d)?.value === "1" && total(d).changed, "after three Next: " + JSON.stringify(d));
      assert(d.rows.map((r) => r.name).join() === "n,total", "the rows are not the script's own: " + d.rows.map((r) => r.name));
      assert(await page.run(`!document.getElementById("pc").hidden && document.querySelector("#lines .ln.pc") === document.querySelector("#lines .ln:nth-child(3)")`), "the line that runs next is not marked");
      // the bar of that line: 3:1 against the editor (a mark that is not text)
      const bar = await page.run(barRatio);
      assert(bar >= 3, `the bar of the line that runs next is ${bar.toFixed(2)}:1 on the editor`);
      assert(await page.run(`document.getElementById("dbg-steps").getAttribute("role") === "group" && document.querySelectorAll('#dbg-vars th[scope="row"]').length === 2`), "the step keys are not a group, or the variables have no header cells");
      for (let i = 0; i < 3; i++) await click(page, "dbg-back");
      const one = await dbgView(page);
      assert(one.at === 0 && JSON.stringify(one.rows) === JSON.stringify(first.rows), "back at stop 1 the rows are not the first stop's: " + one.rows.map((r) => r.name));
      for (let i = 0; i < 3; i++) await click(page, "dbg-fwd");
      assert((await dbgView(page)).state === "stopped", "three Forward did not return to now");
      await click(page, "dbg-back");
      d = await dbgView(page);
      assert(d.state === "back" && d.line === 4 && total(d)?.value === "0", "Back did not show stop 3 as it was: " + JSON.stringify(d));
      assert((await page.run(`document.getElementById("dbg-at").textContent`)).startsWith("Looking back: stop 3 of 4"), "the heading does not say where Back is");
      await click(page, "dbg-fwd");
      assert((await dbgView(page)).state === "stopped", "Forward did not return to now");
      await page.run(`document.querySelector('#lines .ln:nth-child(7)').click()`);      // line 7: last=$line, inside the copy
      assert(await page.run(`document.querySelector('#lines .ln:nth-child(7)').classList.contains("bp") && JSON.parse(localStorage.getItem("bash.v2")).bps["script.sh"].join() === "7"`), "the breakpoint is not drawn or not kept");
      await click(page, "dbg-cont");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 7`, 15000);
      d = await dbgView(page);
      assert(d.sub === 1 && (await page.run(`document.getElementById("dbg-note").textContent`)).includes("copy of the shell"), "the copy is not marked");
      assert(total(d)?.value === "6", "total is not 6 at line 7: " + JSON.stringify(d));
      await page.run(painted);
      await page.shot(shots + "debug-b.png");
      // the panel's text, the line that runs next and the step keys at 4.5:1 in every distro's colours
      for (const distro of ["debian", "ubuntu", "fedora", "arch", "alpine"]) {
        await page.run(`document.documentElement.dataset.distro = ${JSON.stringify(distro)}`);
        for (const sel of ["#dbg-at", "#dbg-cmd", "#dbg-note p", ".inspect h3:nth-of-type(2)", "#dbg-vars tr.new th", "#dbg-vars tr.new td", "#dbg-vars th", "#dbg-status .say", ".inspect .all", "#lines .ln.pc", "#dbg-cont", "#dbg-next"]) {
          const r = await page.run(ratioOf(sel));
          assert(r >= 4.5, `${distro}: ${sel} is ${r.toFixed(2)}:1`);
        }
      }
      await page.run(`document.documentElement.dataset.distro = "debian"`);
      await click(page, "debug");      // Stop debugging
      await dbgWait(page, `T.dbg().state === "ended" && !document.getElementById("src").readOnly`, 15000);
      assert((await page.run(`document.getElementById("dbg-at").textContent`)) === "Stopped", "after Stop the heading is not Stopped");
      await page.shot(shots + "debug-b-ended.png");
      await page.run(`document.querySelector('#lines .ln:nth-child(7)').click()`);      // a second click takes the breakpoint away
      assert(await page.run(`!document.querySelector("#lines .ln.bp") && localStorage.getItem("bash.v2").includes('"bps":{}')`), "a click on a breakpoint did not remove it");
      await type(page, 'trap -p; echo "BE=[$BASH_ENV]"; ls -A /tmp/.dbg | tr "\\n" " "; echo\r');
      await shows(page, "BE=[]"); await shows(page, "chan.pid ev ");
      // Run closes the ended session
      await click(page, "run");
      await dbgWait(page, `T.dbg().state === "off" && document.getElementById("dbg").hidden`, 5000);
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // typed by hand, with arguments; and a script outside ~/project
  async debugtyped() {
    const s = await site(), page = await ready(s.url);
    try {
      await page.wait(`T.dbg().installed`, 30000);      // the channel is there: a `debug` typed now is heard
      await type(page, "debug script.sh Anna two\r");
      await dbgWait(page, `T.dbg().state === "stopped"`, 30000);
      assert((await page.run("JSON.stringify(T.dbg().args)")) === '["Anna","two"]', "the arguments are not shown");
      await click(page, "dbg-cont");      // no breakpoint: runs free to the end
      await shows(page, "What is your name?");
      await type(page, "Ben\r");
      await dbgWait(page, `T.dbg().state === "ended"`, 30000);
      assert((await page.run(`document.getElementById("dbg-at").textContent`)) === "Ended with exit code 0", "the end is not said");
      await type(page, "printf 'echo out-$((6 * 7))\\n' > /tmp/o.sh; debug /tmp/o.sh\r");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().path === null`, 30000);
      assert((await state(page)) === "/tmp/o.sh is outside ~/project: the debugger shows its stops, not its text", "no word about a script outside ~/project: " + await state(page));
      assert(await page.run(`document.getElementById("pc").hidden`), "a line is marked in a file that is not the script");
      await click(page, "dbg-cont"); await shows(page, "out-42");
      await dbgWait(page, `T.dbg().state === "ended"`, 30000);
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the editor cannot be typed in during a session, also in a tab a stop opened; F5 sets a breakpoint; F7 and F8 work
  // from the terminal too, and do nothing behind a dialog
  async debugedit() {
    const s = await site(), page = await ready(s.url);
    const key = async (k, code, text) => { for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code, ...(type === "rawKeyDown" && text ? { text } : {}) }); };
    const src = () => page.run(`document.getElementById("src").value`);
    const TEXT = "#!/bin/bash\necho one\n\nsource lib.sh\necho three\n";
    try {
      await type(page, "echo 'echo in-lib' > lib.sh\r");
      await page.wait(`T.tree().some((e) => e.path === "lib.sh")`, 8000);
      await setCode(page, TEXT);
      // the caret on the empty line 3: the breakpoint goes on line 4, the next with a command
      await page.run(`(() => { const ta = document.getElementById("src"); ta.focus(); ta.setSelectionRange(${TEXT.indexOf("\n\n") + 1}, ${TEXT.indexOf("\n\n") + 1}); })()`);
      await key("F5", 116);
      assert(await page.run(`document.querySelector('#lines .ln:nth-child(4)').classList.contains("bp") && document.querySelectorAll("#lines .ln.bp").length === 1`), "F5 did not set a breakpoint on line 4");
      assert(await page.run(`document.querySelector('#lines .ln:nth-child(4)').textContent.includes("breakpoint")`), "a breakpoint is not said to a screen reader");
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 2`, 30000);
      // F7 with the keyboard in the terminal (Debug put it there)
      assert(await page.run(`document.activeElement.closest("#term") !== null`), "after Debug the keyboard is not in the terminal");
      await key("F7", 118);
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 4`, 15000);
      // behind a dialog (Help) F7 and F8 do nothing
      await click(page, "help-btn");
      for (const [k, code] of [["F7", 118], ["F8", 119]]) {
        await key(k, code);
        const v = await dbgView(page);
        assert(v.state === "stopped" && v.line === 4, `${k} acted behind the Help dialog: ` + JSON.stringify(v));
      }
      await page.run(`document.getElementById("help").close()`);
      // typing in the editor changes nothing: letters, Tab, Enter
      for (const [path, text] of [["script.sh", TEXT], ["lib.sh", "echo in-lib\n"]]) {
        if (path === "lib.sh") { await click(page, "dbg-into"); await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().path === "lib.sh"`, 15000); }
        assert((await page.run(`document.querySelector("#tabs .on .nm").textContent`)) === path, "the stop's tab is not open: " + path);
        await page.run(`document.getElementById("src").focus()`);
        await page.send("Input.insertText", { text: "zz" });
        await key("Tab", 9); await key("Enter", 13, "\r");
        assert((await src()) === text, `the text of ${path} changed during the session: ` + JSON.stringify(await src()));
      }
      await key("F8", 119);      // Continue, with a breakpoint: to the end (none is reached again)
      await dbgWait(page, `T.dbg().state === "ended"`, 30000);
      assert(!(await page.run(`document.getElementById("src").readOnly`)), "the editor stays read-only after the end");
      await page.run(`document.getElementById("src").focus()`);
      const was = await src();
      await page.send("Input.insertText", { text: "#" });
      assert((await src()) !== was, "after the end typing does nothing");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // nothing rewrites the script during a session: Examples, New, Open, the tree's new / rename / delete, a tab's × and
  // a tab's rename are refused and say why; afterwards they work; breakpoints follow a rename and a delete, also of a
  // file named __proto__, and go with lines a saved file no longer has and with a file deleted in the terminal
  async debuglock() {
    const s = await site(), page = await ready(s.url);
    const key = (k, metaKey = false) => page.run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, metaKey: ${metaKey}, bubbles: true }))`);
    const focus = (p) => page.run(`document.querySelector('#files [data-path="${p}"]').focus()`);
    const bps = () => page.run(`JSON.stringify(JSON.parse(localStorage.getItem("bash.v2")).bps)`);
    const rename = async (from, to) => {
      await focus(from); await key("F2");
      await page.wait(`document.querySelector("#files input")`, 5000);
      await page.run(`(() => { const i = document.querySelector("#files input"); i.value = ${JSON.stringify(to)}; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`);
      await page.wait(`T.tree().some((e) => e.path === ${JSON.stringify(to)})`, 8000);
    };
    const LOCK = "Not while debugging";
    const dir = mkdtempSync(join(tmpdir(), "bash-open-"));
    writeFileSync(join(dir, "opened.sh"), "echo opened\n");
    try {
      await type(page, "echo 'echo x' > other.sh\r");
      await page.wait(`T.tree().some((e) => e.path === "other.sh")`, 8000);
      await page.run(`document.querySelector('#lines .ln:nth-child(3)').click()`);      // empty: the breakpoint goes on line 4
      assert((await page.run(`JSON.stringify(JSON.parse(localStorage.getItem("bash.v2")).bps)`)) === '{"script.sh":[4]}', "the breakpoint is not on line 4");
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped"`, 30000);
      const was = () => page.run(`JSON.stringify([T.tree(), [...document.querySelectorAll("#tabs .nm")].map((n) => n.textContent), document.getElementById("src").value])`);
      const before = await was();
      const marked = `[...["new-btn", "open-btn", "examples", "add", "new-file", "new-dir"].map((id) => document.getElementById(id)), ...document.querySelectorAll("#tabs .tx, #files [data-act]")]`;
      assert(await page.run(`${marked}.every((el) => el.getAttribute("aria-disabled") === "true")`), "the controls do not say they are disabled: " + await page.run(`JSON.stringify(${marked}.map((el) => (el.id || el.className) + "=" + el.getAttribute("aria-disabled")))`));
      const refused = async (what, how) => {
        await page.run(`document.getElementById("state").textContent = ""`);
        await how();
        assert((await state(page)).startsWith(LOCK), `${what} was not refused: ` + await state(page));
        assert(!(await page.run(`document.getElementById("ask").open || !!document.querySelector("#files input, #tabs input")`)), `${what} asked something or opened a name`);
      };
      await refused("Examples", () => page.run(`(() => { const s = document.getElementById("examples"); s.value = "loops"; s.dispatchEvent(new Event("change")); })()`));
      for (const id of ["new-btn", "open-btn", "add", "new-file", "new-dir"]) await refused(id, () => click(page, id));
      await refused("a tab's ×", () => page.run(`document.querySelector("#tabs .tx").click()`));
      await refused("a tab's double-click", () => page.run(`document.querySelector("#tabs .tab").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`));
      await refused("F2 on a tab", async () => { await page.run(`document.querySelector("#tabs .tab").focus()`); await key("F2"); });
      for (const k of ["F2", "Delete"]) await refused(k + " in the tree", async () => { await focus("other.sh"); await key(k); });
      await refused("Cmd+Backspace in the tree", async () => { await focus("other.sh"); await key("Backspace", true); });
      await refused("the row's ×", () => page.run(`document.querySelector('#files [data-path="other.sh"] [data-act="remove"]').click()`));
      // a file chosen in Open's window (opened before the session began) is not taken
      await refused("a file chosen to open", async () => {
        const { result: { root: doc } } = await page.send("DOM.getDocument");
        const { result: { nodeId } } = await page.send("DOM.querySelector", { nodeId: doc.nodeId, selector: "#open-in" });
        await page.send("DOM.setFileInputFiles", { files: [join(dir, "opened.sh")], nodeId });
      });
      assert((await was()) === before, "something changed during the session");
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "ended"`, 15000);
      assert(!(await state(page)).startsWith(LOCK), "the refusal stays after the end: " + await state(page));
      assert(await page.run(`${marked}.every((el) => !el.hasAttribute("aria-disabled"))`), "the controls still say they are disabled");
      // afterwards: a rename, and the breakpoint goes with it; a delete takes it away
      await rename("script.sh", "s2.sh");
      assert((await bps()) === '{"s2.sh":[4]}', "the breakpoint did not follow the rename");
      await focus("s2.sh"); await key("Delete");
      await page.wait(`document.getElementById("ask").open`, 5000); await click(page, "ask-yes");
      await page.wait(`!T.tree().some((e) => e.path === "s2.sh")`, 8000);
      assert((await bps()) === "{}", "the breakpoint of a deleted file stayed");
      // a line past a file's end loses its breakpoint when the file is saved
      await page.run(`document.querySelector('#files [data-path="other.sh"]').click()`);
      await page.wait(`document.querySelector("#tabs .on .nm")?.textContent === "other.sh"`, 5000);
      await setCode(page, "echo 1\necho 2\necho 3\n");
      await page.run(`document.querySelector('#lines .ln:nth-child(3)').click()`);
      assert((await bps()) === '{"other.sh":[3]}', "no breakpoint on line 3 of other.sh: " + await bps());
      await setCode(page, "echo 1\n");
      await page.wait(`localStorage.getItem("bash.v2").includes('"bps":{}')`, 10000).catch(async () => { throw new Error("a breakpoint past the end of the saved file stayed: " + await bps()); });
      // a file named like an Object property is a file like any other: its breakpoint is kept, drawn and follows a rename
      await type(page, "echo 'echo c' > constructor\r");
      await page.wait(`T.tree().some((e) => e.path === "constructor")`, 8000);
      await page.run(`document.querySelector('#files [data-path="constructor"]').click()`);
      await page.wait(`document.querySelector("#tabs .on .nm")?.textContent === "constructor"`, 5000);
      await page.run(`document.querySelector('#lines .ln:nth-child(1)').click()`);
      assert((await bps()) === '{"constructor":[1]}' && await page.run(`document.querySelector("#lines .ln:nth-child(1)").classList.contains("bp")`), "no breakpoint can be set in a file named constructor: " + await bps());
      await rename("constructor", "__proto__");
      assert((await bps()) === '{"__proto__":[1]}', "the breakpoint did not follow the rename to __proto__: " + await bps());
      // a file deleted in the terminal: its breakpoint goes when the tree's listing comes back
      await type(page, "rm __proto__\r");
      await page.wait(`!T.tree().some((e) => e.path === "__proto__")`, 8000);
      await page.wait(`localStorage.getItem("bash.v2").includes('"bps":{}')`, 5000).catch(async () => { throw new Error("the breakpoint of a file deleted in the terminal stayed: " + await bps()); });
      clean(page);
    } finally { await page.close(); s.close(); rmSync(dir, { recursive: true, force: true }); }
  },
  // a debug inside the debugged script neither opens a second panel nor ends the first; a double click on Next line
  // answers one stop; a second end changes nothing; two stops at once each get their turn
  async debugnest() {
    const s = await site(), page = await ready(s.url);
    try {
      await type(page, "echo 'echo inner-$((2 * 3))' > inner.sh\r");
      await setCode(page, "#!/bin/bash\necho one\ndebug inner.sh\necho two\necho three\necho \"sess=$PPID\"\n");
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 2`, 30000);
      const sess = await page.run(`T.dbg().count`);
      for (const line of [3, 4]) { await click(page, "dbg-next"); await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === ${line}`, 30000); }
      await shows(page, "inner-6");
      assert((await page.run("T.dbg().count")) === sess + 2, "the inner session's stops were shown");
      const n = await page.run("T.dbg().count");
      await page.run(`document.getElementById("dbg-next").click(); document.getElementById("dbg-next").click()`);
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().count === ${n + 1}`, 15000);
      assert((await page.run("T.dbg().line")) === 5, "a double click skipped a stop: at line " + await page.run("T.dbg().line"));
      await click(page, "dbg-cont");
      await dbgWait(page, `T.dbg().state === "ended"`, 30000);
      assert((await page.run("T.dbg().exit")) === 0, "the end is not the outer script's");
      // a second end of the session (any program can write one into the channel) changes nothing: the first counts.
      // A stop of the same session written after it is answered: then the end has been taken in too.
      const id = /sess=(\d+)/.exec(await page.run("T.screen()"))?.[1], d = `/tmp/.dbg/s.${id}`;
      assert(id, "the script did not say its session");
      await type(page, `mkdir -p ${d} && mkfifo ${d}/r.123 && exec 7<>${d}/r.123; printf 'end\\t%s\\t9\\nstop\\t%s\\t123\\t1\\t/x\\t1\\t0\\t0\\tc\\n' ${id} ${id} 1<>/tmp/.dbg/ev; read -r a <&7; exec 7<&-; rm -rf ${d}; echo "answered-$a"\r`);
      await shows(page, "answered-x");
      assert((await page.run("T.dbg().exit")) === 0 && (await page.run(`document.getElementById("dbg-at").textContent`)) === "Ended with exit code 0", "a second end changed the ended session: " + await page.run(`document.getElementById("dbg-at").textContent`));
      // a pipeline of two blocks: both stop at once; one is shown, the other waits its turn and is shown after it
      await setCode(page, '#!/bin/bash\n{ echo a; echo b; } | { while read -r l; do echo "got-$l"; done; }\necho "end-$((3 * 3))"\n');
      await click(page, "debug");      // Close debugger
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 2`, 30000);
      for (let i = 0; i < 80 && (await page.run("T.dbg().state")) === "stopped"; i++) {
        const c = await page.run("T.dbg().count");
        await click(page, "dbg-into");
        await dbgWait(page, `T.dbg().state === "ended" || (T.dbg().state === "stopped" && T.dbg().count > ${c})`, 15000);
      }
      await shows(page, "end-9");
      assert((await page.run("T.dbg().state")) === "ended" && /got-a[\s\S]*got-b/.test(await page.run("T.screen()")), "the pipeline did not run to its end under Step into");
      // a fault while the page draws a step does not leave the stop waiting its turn unanswered. Each block of this
      // pipeline waits for the other, so a stop left in the queue would hold the script for good
      await setCode(page, '#!/bin/bash\n{ echo a; } | { read -r l; echo "got-$l"; }\necho "end-$((4 * 4))"\n');
      await click(page, "debug");      // Close debugger
      await click(page, "debug");
      // both blocks stop at once, before their first command: one is shown, the other waits its turn
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 2 && T.dbg().queued === 1`, 30000);
      await page.run(`(() => { const bar = document.getElementById("dbg-bar"); Object.defineProperty(bar, "textContent", { configurable: true, set() { delete bar.textContent; throw new Error("a drawing fault"); } }); })()`);
      const c = await page.run("T.dbg().count");
      await click(page, "dbg-into");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().count > ${c}`, 15000);
      const fault = page.logs.findIndex((l) => l.includes("a drawing fault"));
      assert(fault >= 0, "the drawing fault did not happen");
      page.logs.splice(fault, 1);
      await click(page, "dbg-cont");
      await dbgWait(page, `T.dbg().state === "ended"`, 30000);
      await shows(page, "got-a"); await shows(page, "end-16");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the channel removed or killed in the terminal: the next Debug works, and so does a `debug` typed by hand
  async debugagain() {
    const s = await site(), page = await ready(s.url);
    const once = async () => {
      if ((await page.run("T.dbg().state")) === "ended") await click(page, "debug");      // Close debugger
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped"`, 30000);
      await click(page, "dbg-cont");
      await shows(page, "What is your name?"); await type(page, "Ann\r");
      await dbgWait(page, `T.dbg().state === "ended"`, 30000);
      await page.run("T.term.clear()");
    };
    try {
      await type(page, "rm -rf /tmp/.dbg; echo gone-$((1 + 1))\r"); await shows(page, "gone-2");
      await once();
      await type(page, 'kill "$(cat /tmp/.dbg/chan.pid)"; echo killed-$((1 + 2))\r'); await shows(page, "killed-3");
      await once();
      await type(page, `echo "[$(ls -A /tmp/.dbg | tr '\\n' ' ')|$(ps -eo args | grep -c '[c]han.pid && exec')]"\r`);
      await shows(page, "[chan.pid ev |1]");
      // killed with nothing pressed: the page puts the channel back by itself, and a `debug` typed by hand is heard
      await type(page, `p=$(cat /tmp/.dbg/chan.pid); kill "$p"; until c=$(cat /tmp/.dbg/chan.pid) && [ "$c" != "$p" ] && ps -o pid= --ppid "$c" | grep -q .; do sleep 0.1; done; debug script.sh\r`);
      await dbgWait(page, `T.dbg().state === "stopped"`, 30000);
      await click(page, "dbg-cont");
      await shows(page, "What is your name?"); await type(page, "Cy\r");
      await dbgWait(page, `T.dbg().state === "ended"`, 30000);
      // killed once more with nothing pressed: not put back a second time, and nothing said until Debug is pressed;
      // then Debug sets it up again
      await click(page, "debug");      // Close debugger
      await type(page, 'kill "$(cat /tmp/.dbg/chan.pid)"\r');
      await page.wait(`!T.dbg().installed || document.getElementById("state").textContent === ${JSON.stringify(NO_START)}`, 15000);
      assert((await state(page)) !== NO_START, "the status line says the debugger did not start, and nobody pressed Debug");
      await once();
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // what comes from the script is text: markup in a value, U+202E in a value, in the command and in the script's name
  async debugtext() {
    const s = await site(), page = await ready(s.url);
    try {
      await setCode(page, "#!/bin/bash\nx='<img src=x onerror=1>' z=({1..101})\ny=$'a\\u202eb'\necho \"c\u202ed\" > /dev/null\necho \"traps=[$(trap -p DEBUG | wc -c)]\"\n");
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 2`, 30000);
      for (const line of [3, 4]) { await click(page, "dbg-next"); await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === ${line}`, 15000); }
      const cmd = await page.run(`document.getElementById("dbg-cmd").textContent`);
      assert(!cmd.includes("\u202e") && cmd.includes("\ufffd"), "the command is shown with its U+202E: " + JSON.stringify(cmd));
      const cells = JSON.parse(await page.run(`JSON.stringify([...document.querySelectorAll("#dbg-vars tbody tr")].map((r) => [...r.cells].map((c) => c.textContent)))`));
      const named = (n) => cells.find((c) => c[0].replace(/, changed$/, "") === n), x = named("x"), y = named("y");
      assert(x?.[1] === '"<img src=x onerror=1>"' && (await page.run(`document.querySelector("#dbg img") === null`)), "the markup is not shown as text: " + JSON.stringify(cells));
      assert(y && !y[1].includes("\u202e") && y[1].includes("\ufffd"), "U+202E of a value is shown as it is: " + JSON.stringify(y));
      // the 101st element is counted in a row of its own, which has no name: plain cells, no header cell
      assert(cells.some((c) => c[1] === "\u2026 1 more") && (await page.run(`[...document.querySelectorAll("#dbg-vars th")].every((th) => th.textContent.trim())`)), "a row without a name has a header cell: " + JSON.stringify(cells.filter((c) => !c[0].trim())));
      assert(!(await page.run("JSON.stringify(T.dbg())")).includes("\u202e"), "T.dbg() gives U+202E");
      await click(page, "dbg-cont");      // no breakpoint: the trap goes, the script runs free
      await dbgWait(page, `T.dbg().state === "ended"`, 30000);
      await shows(page, "traps=[0]");
      // a script in ~/project whose name the page does not handle (U+202E in it): said so, and masked in the status
      // line and the bar
      await type(page, "printf 'echo hi\\n' > $'a\\u202eb.sh'; debug $'a\\u202eb.sh'\r");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().path === null`, 30000);
      const said = await state(page), bar = await page.run(`document.getElementById("dbg-bar").textContent`);
      assert(said === "a�b.sh is in ~/project, but its name has characters the page does not handle: the debugger shows its stops, not its text", "the status line does not say the name is the trouble: " + JSON.stringify(said));
      assert(!bar.includes("‮") && bar.includes("a�b.sh"), "the bar shows the name with its U+202E: " + JSON.stringify(bar));
      await click(page, "dbg-cont");
      await dbgWait(page, `T.dbg().state === "ended"`, 30000);
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // look B's band with the Debug key at every width between the phone's layout and a wide screen: nothing overflows or
  // covers another part, for each of the key's names; the panel and the step keys fit where they show
  async debugband() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    const fits = `(() => { const b = document.querySelector("header").getBoundingClientRect(), out = [];
      const parts = [".mark", "#distros", "#state", ".go"].map((q) => [q, document.querySelector(q).getBoundingClientRect()]).filter(([, r]) => r.width);
      for (const [q, r] of parts) if (r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.bottom > b.bottom + 0.5) out.push(q + " outside the band");
      for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) { const [p, a] = parts[i], [q, c] = parts[j];
        if (a.left < c.right - 0.5 && c.left < a.right - 0.5 && a.top < c.bottom - 0.5 && c.top < a.bottom - 0.5) out.push(p + " covers " + q); }
      for (const id of ["run", "debug", "stop", "settings-btn", "help-btn"]) { const r = document.getElementById(id).getBoundingClientRect(); if (r.right > b.right + 0.5) out.push(id + " cut"); }
      const t = document.querySelector(".tabbar").getBoundingClientRect(), st = document.getElementById("dbg-steps").getBoundingClientRect();
      if (st.width && (st.right > t.right + 0.5 || st.left < t.left - 0.5)) out.push("the step keys leave the tab row");
      for (const b of document.querySelectorAll("#dbg-steps button")) if (b.offsetParent && b.scrollWidth > b.clientWidth + 1) out.push(b.id + " is cut");
      const f = document.getElementById("files").getBoundingClientRect();
      for (const id of ["new-file", "new-dir"]) if (document.getElementById(id).getBoundingClientRect().right > f.right + 0.5) out.push(id + " is cut");
      const tb = document.getElementById("tabs"); if (tb.scrollWidth > tb.clientWidth + 1) out.push("the tabs are squeezed");
      if (document.documentElement.scrollWidth > innerWidth) out.push("the page is wider than the window");
      return out.join(", "); })()`;
    // the panel: a column of its own from 1100 px, under 1100 px under the editor and over the terminal; the editor
    // keeps 60 characters of code either way (counted with a scrollbar, which a long script has)
    const placed = (w) => `(() => { const r = (id) => document.getElementById(id).getBoundingClientRect(), [f, e, p, t] = ["files", "ed", "dbg", "term"].map(r);
      const chars = (document.getElementById("ed").offsetWidth - 15 - document.getElementById("gut").offsetWidth - 18) / T.cell[0];
      const ok = ${w} < 1100 ? p.top >= e.bottom - 0.5 && p.bottom <= t.top + 0.5 && p.left >= f.right - 0.5 : p.left >= e.right - 0.5 && p.left >= t.right - 0.5;
      return ok && chars >= 60 ? "" : JSON.stringify({ chars: chars.toFixed(1), files: [f.left, f.right], ed: [e.left, e.top, e.right, e.bottom], dbg: [p.left, p.top, p.right, p.bottom], term: [t.left, t.top, t.right] }); })()`;
    try {
      for (const w of [821, 900, 1000, 1099, 1100, 1200, 1280, 1440]) {
        await page.size(w, 900);
        await page.wait(`document.documentElement.clientWidth === ${w}`);
        for (const [label, dbg] of [["Debug", ""], ["Stop debugging", "on"], ["Close debugger", "ended"]]) {
          await page.run(`(() => { document.getElementById("debug").firstChild.textContent = ${JSON.stringify(label)}; document.body.dataset.dbg = ${JSON.stringify(dbg)};
            document.getElementById("dbg").hidden = document.getElementById("dbg-steps").hidden = ${JSON.stringify(!dbg)}; })()`);
          const bad = await page.run(fits);
          assert(!bad, `at ${w} px with "${label}": ${bad}`);
          assert((await page.run(statusLines)) === 2, `at ${w} px with "${label}" a long status does not take two lines`);
          const where = dbg && await page.run(placed(w));
          assert(!where, `at ${w} px the panel is not where it belongs, or the editor is too narrow: ${where}`);
          if (dbg === "on") await page.shot(shots + `debug-band-${w}.png`);
        }
      }
    } finally { await page.close(); s.close(); }
  },
  // one Debug at a time, given up after 10 s: while the debugger's file is not answered Debug says it is starting,
  // then that it did not start. That request is never answered: the page gives it up, and once the file can be
  // fetched a double click on Debug types the command once. The keyboard stays on the step keys. After the end "Close debugger" only closes, a refused
  // Debug or Run keeps the look-back. A set-up that ends after "did not start" takes that text away and types nothing.
  // F8 starts a new Debug, a click while it starts does nothing, the band's Stop ends it, and Run (F9) closes the
  // ended session. Debug is never `disabled` (the keyboard would leave it).
  async debugstart() {
    let serve = false;
    const s = await site(true, {}, (url) => (!serve && url.includes("debug-hook.sh") ? new Promise(() => {}) : null)), page = await ready(s.url);
    const typed = async () => (await page.run("T.screen()")).split("debug script.sh").length - 1;
    const focused = () => page.run("document.activeElement.id || document.activeElement.tagName");
    const says = (text, ms, what) => page.wait(`document.getElementById("state").textContent === ${JSON.stringify(text)}`, ms).catch(async () => { throw new Error(`${what}: ${await state(page)}`); });
    try {
      await page.run(`(() => { const b = document.getElementById("debug"); window.madeDisabled = false;
        new MutationObserver((rs) => { if (rs.some((r) => r.oldValue === null)) window.madeDisabled = true; }).observe(b, { attributeFilter: ["disabled"], attributeOldValue: true }); })()`);
      assert(!(await page.run("T.dbg().installed")), "the debugger was set up although its file was held back");
      await click(page, "debug");
      await says(STARTING, 5000, "the status line does not say the debugger is starting");
      await click(page, "debug"); await pressKey(page, "F8", 119);      // while it starts: nothing more
      await says(NO_START, 30000, "the status line does not say the debugger did not start");
      serve = true;      // the request above stays unanswered: a Debug that waited for it would say "did not start" again
      await type(page, "echo idle-$((4 + 4))\r"); await shows(page, "idle-8");
      await page.run(`(() => { const b = document.getElementById("debug"); b.click(); b.click(); })()`);
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 4`, 30000);
      assert((await typed()) === 1, `the command was typed ${await typed()} times:\n` + await page.run("T.screen()"));
      await click(page, "new-btn");      // refused: said until the end
      assert((await state(page)).startsWith("Not while debugging"), "New was not refused: " + await state(page));
      // Enter on Next line: line 4 reads a name, so the script runs (waits) until one is typed
      await page.run(`document.getElementById("dbg-next").focus()`);
      await pressKey(page, "Enter", 13, "\r");
      await dbgWait(page, `T.dbg().state === "running"`, 5000);
      assert(await page.run(`document.getElementById("dbg-next").getAttribute("aria-disabled") === "true"`), "Next line does not say it is unavailable while the script runs");
      await pressKey(page, "Enter", 13, "\r"); await pressKey(page, " ", 32, " "); await pressKey(page, "F7", 118);      // nothing to answer
      assert((await page.run("T.dbg().state")) === "running" && !(await state(page)).startsWith("The debugger lost"), "a step key acted while the script ran: " + await state(page));
      await type(page, "Ann\r");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 6`, 15000);
      assert((await focused()) === "dbg-next", "after a step the keyboard is not on Next line: " + await focused());
      await page.run(`document.getElementById("dbg-cont").focus()`);
      await pressKey(page, "Enter", 13, "\r");
      await dbgWait(page, `T.dbg().state === "ended"`, 30000);
      await shows(page, "Hello, Ann!");
      assert((await focused()) === "dbg-back", "at the end the keyboard is not on Back: " + await focused());
      assert(!(await state(page)).startsWith("Not while debugging"), "the refusal stays after the end: " + await state(page));
      // a Debug (F8) or a Run the busy terminal refuses leaves the ended session to look back at
      const look = JSON.stringify(await dbgView(page));
      await type(page, "bash -c 'echo held-$((3 + 3)); exec cat'\r"); await shows(page, "held-6");
      await pressKey(page, "F8", 119);
      await says(BUSY, 10000, "F8 at a busy terminal was not refused");
      assert(JSON.stringify(await dbgView(page)) === look, "a refused Debug threw the look-back away: " + JSON.stringify(await dbgView(page)));
      await page.run(`document.getElementById("state").textContent = ""`);
      await click(page, "run");
      await says(BUSY, 10000, "Run at a busy terminal was not refused");
      assert(JSON.stringify(await dbgView(page)) === look, "a refused Run threw the look-back away: " + JSON.stringify(await dbgView(page)));
      await type(page, "\x03"); await page.wait("T.screen().endsWith('⇒')", 10000);
      // Close debugger closes, and runs nothing
      await click(page, "debug");
      assert((await page.run("T.dbg().state")) === "off", "Close debugger did not close the panel");
      await type(page, "echo closed-$((5 + 5))\r"); await shows(page, "closed-10");
      assert((await page.run("T.dbg().state")) === "off" && (await typed()) === 1, "Close debugger started a new run:\n" + await page.run("T.screen()"));
      // a set-up that ends after the press was given up: "did not start" goes, and nothing is typed. The check of the
      // channel reads its pid file, made a named pipe here: it waits until the terminal writes the pid into it
      await type(page, "p=$(cat /tmp/.dbg/chan.pid) && rm /tmp/.dbg/chan.pid && mkfifo /tmp/.dbg/chan.pid && echo gated-$((1 + 1))\r"); await shows(page, "gated-2");
      await click(page, "debug");
      await says(NO_START, 30000, "the status line does not say the debugger did not start while its channel is checked");
      await type(page, 'echo "$p" > /tmp/.dbg/chan.pid; rm /tmp/.dbg/chan.pid; echo "$p" > /tmp/.dbg/chan.pid; echo opened-$((2 + 2))\r'); await shows(page, "opened-4");
      await page.wait(`document.getElementById("state").textContent !== ${JSON.stringify(NO_START)}`, 15000)
        .catch(async () => { throw new Error("the status line still says the debugger did not start after it was set up: " + await state(page)); });
      assert((await typed()) === 1, "a set-up that ended late typed the command:\n" + await page.run("T.screen()"));
      // F8 starts a new Debug. A click while it starts (the command typed, the session not begun) does nothing, and
      // says nothing of a busy terminal: the shell's own function `debug` holds the start back a moment
      await type(page, 'debug() { sleep 3; command debug "$@"; }; echo slow-$((3 + 4))\r'); await shows(page, "slow-7");
      await page.run(`(() => { const st = document.getElementById("state"); window.said = []; new MutationObserver(() => said.push(st.textContent)).observe(st, { childList: true, characterData: true, subtree: true }); })()`);
      await pressKey(page, "F8", 119);
      await page.wait(`T.screen().split("debug script.sh").length === 3`, 15000);
      assert((await state(page)) === STARTING, "while the typed command starts, the status line does not say the debugger is starting: " + await state(page));
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped"`, 30000);
      assert(!(await page.run("said")).includes(BUSY) && (await typed()) === 2, "a click while the session started said: " + JSON.stringify(await page.run("said")) + "\n" + await page.run("T.screen()"));
      // the band's Stop ends it as Stop debugging does
      await click(page, "stop");
      await dbgWait(page, `T.dbg().state === "ended"`, 15000);
      assert((await page.run(`document.getElementById("dbg-at").textContent`)) === "Stopped", "the band's Stop did not stop the session: " + await page.run(`document.getElementById("dbg-at").textContent`));
      // Run (F9) closes the ended session (the Run key: the "debug" scenario)
      await page.wait("T.screen().endsWith('⇒')", 10000);
      await pressKey(page, "F9", 120);
      await dbgWait(page, `T.dbg().state === "off"`, 10000);
      // a typed command that never starts a session: the status line says the debugger is starting, then that it did not
      await type(page, "\x03"); await page.wait("T.screen().endsWith('⇒')", 10000);      // the script F9 ran waits for a name
      await type(page, 'debug() { :; }; echo mute-$((2 + 5))\r'); await shows(page, "mute-7");
      await page.run("said.length = 0");
      await pressKey(page, "F8", 119);
      await says(NO_START, 20000, "a Debug whose session never started is not said");
      const told = await page.run("said");
      assert(told.at(-1) === NO_START && told.slice(0, -1).every((t) => t === STARTING), "until it gave up, the status line did not say the debugger was starting: " + JSON.stringify(told));
      assert(!(await page.run("window.madeDisabled")), "Debug was made disabled: the keyboard would leave it");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a set-up that failed: Debug stays a key that acts (not "unavailable"), the status line says why and that Debug can
  // be pressed again, and the next press sets up and starts
  async debugretry() {
    let fail = true;
    const s = await site(true, {}, (url) => (fail && url.includes("debug-hook.sh") ? 404 : null)), page = await ready(s.url);
    try {
      await click(page, "debug");
      await page.wait(`document.getElementById("state").textContent.startsWith("The debugger could not be set up")`, 30000)
        .catch(async () => { throw new Error("a failed set-up is not said: " + await state(page)); });
      assert((await state(page)).endsWith("press Debug to try again"), "the status line does not say Debug can be pressed again: " + await state(page));
      assert(!(await page.run(`document.getElementById("debug").hasAttribute("aria-disabled")`)), "Debug says it is unavailable, although pressing it tries again");
      fail = false;
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped"`, 30000);
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "ended"`, 15000);
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // look A: the debugger is a tile under the editor, its keys and caption on that tile's top border, and the bar at the
  // bottom takes the focus colour and says where. From 1340 px the terminal is a column beside them; narrower the
  // terminal is under the tile (the editor at least as high as the terminal, which keeps four lines), and at 900 px (B's arrangement in A's colours) the panel is under the editor, over the
  // terminal. The editor keeps 60 characters of code at each width. The colours of the panel at 4.5:1, the bar of the line that runs next at 3:1.
  async debuga() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    const boxes = () => page.run(`JSON.stringify(Object.fromEntries(["files", "ed", "dbg", "term", "dbg-steps"].map((id) => [id, document.getElementById(id).getBoundingClientRect()])))`).then(JSON.parse);
    const band = () => page.run(`getComputedStyle(document.querySelector("header")).backgroundColor`);
    try {
      await page.run(`setLook("a")`);
      await setCode(page, "#!/bin/bash\n# Count to three\ntotal=0\nfor n in 1 2 3; do\n  total=$((total + n))\ndone\necho \"total=$total\"\n");
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 3`, 30000);
      await click(page, "dbg-next");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 4`, 15000);
      for (const [w, h] of [[1440, 900], [1340, 900], [1339, 900], [1280, 650], [1200, 900], [1100, 800], [900, 800]]) {
        await page.size(w, h);
        await page.wait(`document.documentElement.clientWidth === ${w} && innerHeight === ${h}`);
        await page.run(painted);
        const b = await boxes(), p = b.dbg, e = b.ed, k = b["dbg-steps"], all = JSON.stringify(b);
        assert(p.top >= e.bottom - 2 && p.left >= b.files.right - 0.5 && p.left < e.right, `at ${w} px the debugger is not under the editor: ` + all);
        const chars = await page.run(`(document.getElementById("ed").offsetWidth - 15 - document.getElementById("gut").offsetWidth - 18) / T.cell[0]`);      // with a scrollbar, as in debugband
        assert(chars >= 60, `at ${w} px the editor holds ${chars.toFixed(1)} characters of code, not 60: ` + all);
        assert(await page.run("document.documentElement.scrollWidth <= innerWidth"), `at ${w} px the page is wider than the window`);
        if (w >= 1100) {
          assert(w >= 1340 ? p.right <= b.term.left : p.bottom <= b.term.top + 2, `at ${w} px the debugger is not ${w >= 1340 ? "beside" : "over"} the terminal: ` + all);
          if (w < 1340) assert(e.height >= b.term.height && (h > 650 || e.height >= 170) && await page.run("T.term.rows") >= 4, `at ${w}x${h} the editor is lower than the terminal or than 170 px, or the terminal has under four lines (${await page.run("T.term.rows")}): ` + all);
          // the keys on the tile's top border (on one line at 1440 px; from 1340 to 1439 px the second line is inside
          // the tile, above its first heading)
          const head = await page.run(`document.querySelector("#dbg h3:nth-of-type(2)").getBoundingClientRect().top`);
          assert(k.top < p.top && k.top + 21 > p.top && k.left >= p.left && k.right <= p.right && k.bottom <= head && (w < 1440 || k.height < 30), `at ${w} px the step keys are not on the tile's top border: ${all} heading ${head}`);
          for (const id of ["dbg-back", "dbg-into", "dbg-next", "dbg-cont"]) assert(await onTop(page, id), `at ${w} px ${id} is covered`);
          assert((await page.run(`document.getElementById("dbg-bar").textContent`)) === "DEBUG · script.sh line 4", "the bar does not say where: " + await page.run(`document.getElementById("dbg-bar").textContent`));
          assert((await band()) === "rgb(242, 179, 61)", "the bar does not take the focus colour during the session: " + await band());
        } else assert(p.bottom <= b.term.top + 2, `at ${w} px the debugger is not over the terminal: ` + all);
        if (w === 1440 || w === 1100 || h === 650) await page.shot(shots + `debug-a-${w}x${h}.png`);
      }
      await page.size(1440, 900);
      await page.wait(`document.documentElement.clientWidth === 1440`);
      for (const sel of ["#dbg-at", "#dbg-cmd", ".inspect h3:nth-of-type(2)", "#dbg-vars tr.new th", "#dbg-vars tr.new td", "#dbg-status .say", ".inspect .all", "#lines .ln.pc", "#dbg-cont", "#dbg-next", "#dbg-bar", "#state", "#debug", "#run"]) {
        const r = await page.run(ratioOf(sel));
        assert(r >= 4.5, `${sel} is ${r.toFixed(2)}:1 in look A`);
      }
      const bar = await page.run(barRatio);
      assert(bar >= 3, `the bar of the line that runs next is ${bar.toFixed(2)}:1 on the editor in look A`);
      // the keyboard on a step key: the debugger's tile and caption take the focus colour, not the editor's
      await page.run(`document.getElementById("dbg-next").focus()`);
      const focus = await page.run(`[getComputedStyle(document.getElementById("dbg")).borderTopColor, getComputedStyle(document.querySelector(".editor-pane")).borderTopColor, getComputedStyle(document.getElementById("dbg-steps"), "::before").color].join(" / ")`);
      assert(focus === "rgb(242, 179, 61) / rgb(43, 90, 102) / rgb(242, 179, 61)", "the tile with the keyboard is not the debugger's: " + focus);
      await click(page, "debug");      // Stop debugging
      await dbgWait(page, `T.dbg().state === "ended"`, 15000);
      assert((await band()) === "rgb(19, 55, 64)" && (await page.run(`document.getElementById("dbg-bar").hidden`)), "the bar keeps the session's colour or words after the end: " + await band());
      // after the end the editor's tools are back on its bottom border, apart from Back and Forward
      const [tools, keys] = JSON.parse(await page.run(`JSON.stringify([document.querySelector(".tools").getBoundingClientRect(), document.getElementById("dbg-steps").getBoundingClientRect()])`));
      assert(tools.bottom <= keys.top || keys.right <= tools.left, "the editor's tools and the step keys overlap after the end: " + JSON.stringify([tools, keys]));
      await click(page, "help-btn");
      await page.run(`document.getElementById("help-debug").scrollIntoView()`);
      await page.shot(shots + "help-debug-a.png");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a phone, in both looks, with taps only: Debug, a step, the variables in the panel, Stop debugging, Close debugger.
  // Nothing wider than the screen, every key a finger's size, the panel a card between the editor and the terminal.
  async debugphone() {
    const s = await site(), page = await openPage("about:blank", { width: 390, height: 844 });
    const boxes = () => page.run(`JSON.stringify(Object.fromEntries(["ed", "dbg", "term", "dbg-vars"].map((id) => [id, document.getElementById(id).getBoundingClientRect()])))`).then(JSON.parse);
    try {
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await page.size(390, 844, true);
      await page.send("Page.navigate", { url: s.url });
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒') && T.dbg().installed", 90000);
      await setCode(page, "#!/bin/bash\n# Count to three\ntotal=0\nfor n in 1 2 3; do\n  total=$((total + n))\ndone\necho \"total=$total\"\n");
      for (const look of ["b", "a"]) {
        // A's fonts change the band's widths: a tap is aimed once they are in
        if (look === "a") { await page.run(`setLook("a")`); await page.wait(`[...document.fonts].some((f) => f.family.includes("Martian Mono") && f.status === "loaded")`, 10000); await page.run(painted); }
        await tap(page, "debug");
        await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 3`, 30000);
        await tap(page, "dbg-next");
        await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 4`, 15000);
        assert(await page.run("document.documentElement.scrollWidth <= innerWidth"), `${look}: wider than the screen`);
        for (const id of ["dbg-back", "dbg-fwd", "dbg-into", "dbg-next", "dbg-out", "dbg-cont", "debug"]) {
          const h = await page.run(`document.getElementById(${JSON.stringify(id)}).getBoundingClientRect().height`);
          assert(h >= 42, `${look}: ${id} is too small to touch: ${h} px`);
        }
        let b = await boxes();
        assert(b.dbg.top >= b.ed.bottom - 2 && b.dbg.bottom <= b.term.top + 2 && b.dbg.width >= 360 && b.dbg.height <= 0.45 * 844 && b.ed.height >= 60, `${look}: the panel is not a card between the editor and the terminal: ` + JSON.stringify(b));
        assert(!(await page.run(`document.getElementById("dbg-hidden")?.offsetHeight`)), `${look}: upright, the panel says the terminal is hidden`);
        // the variables: the panel scrolls inside, the page does not
        await page.run(`(() => { const d = document.getElementById("dbg"); d.scrollTop += document.getElementById("dbg-vars").getBoundingClientRect().top - d.getBoundingClientRect().top - 30; })()`);
        b = await boxes();
        assert(b["dbg-vars"].top >= b.dbg.top && b["dbg-vars"].top < b.dbg.bottom - 40 && (await page.run("document.documentElement.scrollTop")) === 0, `${look}: the variables cannot be scrolled into the panel: ` + JSON.stringify(b));
        await page.run(painted);
        await page.shot(shots + `debug-phone-${look}.png`);
        await tap(page, "debug");      // Stop debugging
        await dbgWait(page, `T.dbg().state === "ended"`, 15000);
        await tap(page, "debug");      // Close debugger
        await dbgWait(page, `T.dbg().state === "off"`, 5000);
      }
      await tap(page, "help-btn");
      await page.wait(`document.getElementById("help").open`);
      await page.run(`document.getElementById("help-debug").scrollIntoView()`);
      await page.shot(shots + "help-debug-phone.png");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a phone on its side (844x390, touch), both looks: during a session the editor keeps at least 100 px and the line
  // that runs next is in sight, nothing is wider than the screen, the keys are a finger's size and take a tap. The
  // terminal is hidden until the debugger is closed (also after the end, also with a terminal height saved from a
  // drag), and a line in the panel says so. With no variable of its own yet, the panel says it in one line.
  async debugside() {
    const s = await site(), page = await openPage("about:blank", { width: 844, height: 390 });
    const box = (q) => `JSON.stringify(document.querySelector(${JSON.stringify(q)}).getBoundingClientRect())`;
    try {
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await page.size(844, 390, true);
      await page.send("Page.navigate", { url: s.url });
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒') && T.dbg().installed", 90000);
      await setCode(page, "#!/bin/bash\n# Count to three\ntotal=0\nfor n in 1 2 3; do\n  total=$((total + n))\ndone\necho \"total=$total\"\n");
      for (const look of ["b", "a"]) {
        if (look === "a") { await page.run(`setLook("a")`); await page.wait(`[...document.fonts].some((f) => f.family.includes("Martian Mono") && f.status === "loaded")`, 10000); await page.run(painted); }
        if (look === "a") await page.run(`document.getElementById("app").style.setProperty("--bottom", "200px")`);      // as a drag of the bar leaves it
        await tap(page, "debug");
        await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 3`, 30000);
        await page.run(painted);
        const none = JSON.parse(await page.run(`JSON.stringify((() => { const t = document.getElementById("dbg-vars"), c = t.querySelector("td"), cs = getComputedStyle(c);
          return { text: c.textContent, cells: t.querySelectorAll("td, th").length, left: c.getBoundingClientRect().left - t.getBoundingClientRect().left, width: t.offsetWidth,
            lines: Math.round((c.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight)) }; })())`));
        assert(none.text === "none of the script's own yet" && none.cells === 1 && Math.abs(none.left) < 1 && none.lines === 1, `${look}: the row of no variables is not one line from the table's left edge: ` + JSON.stringify(none));
        await page.shot(shots + `debug-side-none-${look}.png`);
        const where = () => page.run(`(() => { const p = document.getElementById("dbg-hidden"), d = document.getElementById("dbg").getBoundingClientRect(), r = p?.getBoundingClientRect();
          return !!r && r.height > 0 && r.top >= d.top && r.bottom <= d.bottom && p.textContent; })()`);
        assert(/terminal/i.test(await where()), `${look}: nothing in the panel says where the terminal went`);
        const line = JSON.parse(await page.run(`JSON.stringify((() => { const p = document.getElementById("dbg-hidden"), cs = getComputedStyle(p);
          return { text: p.textContent, inset: p.getBoundingClientRect().left - document.getElementById("dbg").getBoundingClientRect().left, whole: p.scrollWidth <= p.clientWidth, lines: Math.round(p.clientHeight / parseFloat(cs.lineHeight)), room: p.offsetHeight + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom) }; })())`));
        assert(line.inset >= 10 && line.whole && line.lines === 1 && line.room <= 30 && /close/i.test(line.text) && /upright/i.test(line.text), `${look}: the line about the terminal is not one short line that says how it comes back: ` + JSON.stringify(line));
        await tap(page, "dbg-next");
        await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 4`, 15000);
        await page.run(painted);
        const ed = JSON.parse(await page.run(box("#ed"))), pc = JSON.parse(await page.run(box("#lines .ln.pc")));
        assert(ed.height >= 100, `${look}: the editor is ${ed.height} px high during a session: ` + JSON.stringify({ ed, dbg: JSON.parse(await page.run(box("#dbg"))), term: JSON.parse(await page.run(box("#term"))) }));
        assert(pc.top >= ed.top - 0.5 && pc.bottom <= ed.bottom + 0.5, `${look}: the line that runs next is out of the editor's sight: ` + JSON.stringify({ ed, pc }));
        assert(await page.run("document.documentElement.scrollWidth === innerWidth"), `${look}: the page is ${await page.run("document.documentElement.scrollWidth")} px wide on a ${await page.run("innerWidth")} px screen`);
        for (const id of ["dbg-back", "dbg-fwd", "dbg-into", "dbg-next", "dbg-out", "dbg-cont", "debug", "stop"]) {
          const h = await page.run(`document.getElementById(${JSON.stringify(id)}).getBoundingClientRect().height`);
          assert(h >= 42 && await onTop(page, id), `${look}: ${id} cannot be tapped (${h} px, or covered)`);
        }
        await page.shot(shots + `debug-side-${look}.png`);
        await tap(page, "dbg-into");      // the loop's line: a tap on a step key steps
        await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 5`, 15000);
        await tap(page, "debug");      // Stop debugging
        await dbgWait(page, `T.dbg().state === "ended"`, 15000);
        await page.run(painted);
        const after = JSON.parse(await page.run(box("#ed")));
        assert(after.height >= 100 && await where(), `${look}: after the end the editor is ${after.height} px high, or the panel no longer says where the terminal is: ` + JSON.stringify({ ed: after, term: JSON.parse(await page.run(box("#term"))) }));
        const row = JSON.parse(await page.run(`JSON.stringify(["new-btn", "open-btn", "save-btn", "examples", "dbg-back", "dbg-fwd"].map((id) => {
          const el = document.getElementById(id), strip = el.parentElement, was = strip.scrollLeft;
          el.scrollIntoView({ block: "nearest", inline: "nearest" });      // as a finger scrolls its strip; the page itself must not move
          const r = el.getBoundingClientRect(), ok = r.width > 0 && r.left >= -0.5 && r.right <= innerWidth + 0.5 && document.scrollingElement.scrollLeft === 0 && document.scrollingElement.scrollTop === 0;
          strip.scrollLeft = was;
          return ok && (!id.startsWith("dbg") || r.width <= 120) ? "" : id + " " + Math.round(r.left) + "-" + Math.round(r.right); }).filter(Boolean))`));
        assert(!row.length, `${look}: after the end on its side, tools of the tab row are out of reach, or Back and Forward stretch: ` + row.join(", "));
        await page.shot(shots + `debug-side-ended-${look}.png`);
        await tap(page, "debug");      // Close debugger
        await dbgWait(page, `T.dbg().state === "off"`, 5000);
        await page.wait(`document.getElementById("term").getBoundingClientRect().height >= 40 && T.term.rows >= 3`, 5000)
          .catch(async () => { throw new Error(`${look}: the terminal is not back after Close debugger: ${await page.run(box("#term"))}, ${await page.run("T.term.rows")} rows`); });
      }
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a note that stays until the visitor types (here from a look at the files) survives a press on Debug, as it survives Run:
  // the starting text shows while the session starts, and the note is back once the debugger's own lines go
  async debugnote() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    const GONE = "other.sh was deleted in the terminal";
    try {
      await setCode(page, LOOP3);
      await type(page, "echo x > other.sh\r");
      await page.wait(`!!document.querySelector('#files [data-path="other.sh"]')`, 10000);
      await page.run(`document.querySelector('#files [data-path="other.sh"]').click()`);
      await page.wait(`document.querySelector("#tabs .tab.on")?.textContent.includes("other.sh")`, 5000);
      await type(page, "rm other.sh\r");
      await page.wait(`document.getElementById("state").textContent === ${JSON.stringify(GONE)}`, 10000);
      await page.wait("T.dbg().installed", 30000);
      await page.run(SAID.replace("window.said = []", "window.said = [document.getElementById('state').textContent]"));
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped"`, 30000);
      assert((await page.run("said")).includes(STARTING), "the starting text was not shown: " + JSON.stringify(await page.run("said")));
      await click(page, "debug");      // Stop debugging
      await dbgWait(page, `T.dbg().state === "ended"`, 15000);
      await page.wait(`document.getElementById("state").textContent === ${JSON.stringify(GONE)}`, 5000)
        .catch(async () => { throw new Error("the kept note did not come back after the session: " + JSON.stringify(await page.run("said"))); });
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a switch during a debug session: it counts as a program, so the page asks; No leaves the session as it was; Yes
  // ends it and the next Linux has the debugger; a breakpoint stays with its file; an ended session closes without a question
  async debugswitch() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    try {
      await setCode(page, LOOP3);
      await page.wait("T.dbg().installed", 30000);
      await page.run(`document.querySelector('#lines .ln:nth-child(4)').click()`);
      await click(page, "debug");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 2`, 30000);
      await pickD(page, "ubuntu");
      await page.wait(`document.getElementById("ask").open`, 10000).catch(() => { throw new Error("a switch during a debug session did not ask"); });
      await click(page, "ask-no");
      await sleep(1000);
      const d = await dbgView(page);
      assert((await page.run("T.distro")) === "debian" && d.state === "stopped" && d.line === 2 && (await page.run(`document.getElementById("src").readOnly && !document.getElementById("dbg").hidden`)),
        "No did not leave the session as it was: " + JSON.stringify(d));
      await click(page, "dbg-next");
      await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 3`, 15000);
      await pickD(page, "ubuntu");
      await page.wait(`document.getElementById("ask").open`, 10000);
      await click(page, "ask-yes");
      await runs(page, "ubuntu", 120000);
      assert((await dbgView(page)).state === "off" && !(await page.run(`document.getElementById("src").readOnly`)), "after Yes the session of Debian is still open: " + JSON.stringify(await dbgView(page)));
      assert((await page.run(`JSON.parse(localStorage.getItem("bash.v2")).bps["script.sh"].join()`)) === "4", "the breakpoint did not stay over the switch");
      await dbgRound(page, "ubuntu");
      // the session ended and is only looked back at: a switch closes it, no question
      await page.run(`(() => { const d = document.getElementById("ask"), show = d.showModal.bind(d); window.asked = 0; d.showModal = () => { asked++; show(); }; })()`);
      await pickD(page, "debian");
      await runs(page, "debian", 120000);
      assert((await page.run("asked")) === 0 && (await dbgView(page)).state === "off", "an ended session made the switch ask, or stayed open: " + JSON.stringify(await dbgView(page)));
      await dbgRound(page, "debian, again");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // Debug on Alpine (BusyBox) and on Fedora (bash 5.3): steps, a breakpoint, the variables, Stop
  async debugdistros() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    try {
      await setCode(page, LOOP3);
      await page.run(`document.querySelector('#lines .ln:nth-child(4)').click()`);
      for (const id of ["alpine", "fedora"]) {
        await pickD(page, id);
        await runs(page, id, 120000);
        await dbgRound(page, id);
      }
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // while a distro starts, Debug is off like the picker; it is back after a failed start, and the distro started then has the debugger
  async debugfail() {
    if (LIVE) return "SKIPPED: needs a server that refuses an image";
    const { fedora } = JSON.parse(readFileSync(root + "dist/site/version.json", "utf8")).images;
    const s = await site(true, {}, (url) => (url.includes(fedora) ? sleep(3000).then(() => 404) : null)), page = await openPage("about:blank", { width: 1440, height: 900 });
    try {
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete Navigator.prototype.serviceWorker" });
      await page.send("Page.navigate", { url: s.url });
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒') && T.dbg().installed", 90000);
      await setCode(page, LOOP3);
      await page.run(`document.querySelector('#lines .ln:nth-child(4)').click()`);
      await pickD(page, "fedora");
      await page.wait(`[...document.querySelectorAll("#distros button")].every((b) => b.disabled) && document.getElementById("debug").disabled`, 3000)
        .catch(async () => { throw new Error("while Fedora starts, Debug is not off: disabled=" + await page.run(`document.getElementById("debug").disabled`)); });
      await page.wait(`document.getElementById("notice-text").textContent.includes("Fedora could not be started") && !document.querySelector("#distros button:disabled")`, 60000);
      assert(!(await page.run(`document.getElementById("debug").disabled`)), "after the failed start Debug stayed off");
      await pickD(page, "debian");
      await runs(page, "debian", 120000);
      await dbgRound(page, "debian after a failed start");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the band on a phone: the distro menu, Debug, Run, Stop, Settings and Help, each at least 42 px high and on the screen,
  // at 390 and 360 px, in both looks, idle and in a session. The pictures show the band's rows.
  // In a session on a window up to 480 px wide only Debug, Run, Stop and the status stay in the band (Settings, Help and
  // the distro menu come back when the debugger is closed): the editor keeps 100 px, and every step key is on the screen
  async debugbands() {
    const s = await site(), page = await openPage("about:blank", { width: 390, height: 844 });
    const room = (what) => page.run(`JSON.stringify([(() => { const r = document.getElementById("ed").getBoundingClientRect(); return r.height >= 100 && r.bottom <= innerHeight + 0.5 ? "" : "the editor " + Math.round(r.top) + "-" + Math.round(r.bottom) + " x" + Math.round(r.height); })(),
      ...["dbg-next", "dbg-into", "dbg-out", "dbg-cont", "debug"].map((id) => { const el = document.getElementById(id), r = el.getBoundingClientRect();
        return r.height >= 42 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) ? "" : id + " " + [r.left, r.top, r.right, r.bottom].map(Math.round).join(","); }),
      ...["distro", "settings-btn", "help-btn"].filter((id) => document.getElementById(id).offsetParent).map((id) => id + " still in the band")].filter(Boolean))`).then(JSON.parse).then((bad) => assert(!bad.length, `${what}: ${bad.join(", ")}`));
    const fits = (what, ids = ["distro", "debug", "run", "stop", "settings-btn", "help-btn"]) => page.run(`JSON.stringify(${JSON.stringify(ids)}.map((id) => { const el = document.getElementById(id), r = el.getBoundingClientRect();
      return r.height >= 42 && r.left >= 0 && r.right <= innerWidth + 0.5 && el.offsetParent ? "" : id + " " + Math.round(r.left) + "-" + Math.round(r.right) + " x" + Math.round(r.height); }).filter(Boolean)
      .concat(document.documentElement.scrollWidth > innerWidth ? ["page " + document.documentElement.scrollWidth] : []))`).then(JSON.parse).then((bad) => assert(!bad.length, `${what}: ${bad.join(", ")}`));
    try {
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      for (const [w, h] of [[390, 844], [360, 640]]) {
        await page.size(w, h, true);
        await page.send("Page.navigate", { url: s.url });
        await page.wait("window.T && T.ready && T.screen().endsWith('⇒') && T.dbg().installed", 90000);
        await setCode(page, LOOP3);
        for (const look of ["b", "a"]) {
          if (look === "a") { await page.run(`setLook("a")`); await page.wait(`[...document.fonts].some((f) => f.family.includes("Martian Mono") && f.status === "loaded")`, 10000); }
          await page.run(painted);
          await fits(`${w}x${h} ${look}, idle`);
          await page.shot(shots + `band-${w}x${h}-${look}-idle.png`);
          await tap(page, "debug");
          await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 2`, 30000);
          await page.run(painted);
          await page.shot(shots + `band-${w}x${h}-${look}-session.png`);
          await fits(`${w}x${h} ${look}, in a session`, ["debug", "run", "stop"]);
          await room(`${w}x${h} ${look}, in a session`);
          await tap(page, "debug"); await dbgWait(page, `T.dbg().state === "ended"`, 15000);
          await tap(page, "debug"); await dbgWait(page, `T.dbg().state === "off"`, 5000);
          await page.run(painted);
          await fits(`${w}x${h} ${look}, the debugger closed`);
        }
        await page.run(`setLook("b")`);
      }
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the picker: typed text and a file just made in the terminal come along at once, the old Linux stops, the terminal
  // starts empty, a second click while one is answered starts nothing, a running program makes the page ask, the choice is kept
  async switch() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    try {
      const workers = async () => (await page.send("Target.getTargets")).result.targetInfos.filter((t) => t.type === "worker").length;
      const one = await workers();
      // every distro a switch started (it sets the colours at once)
      await page.run(`window.started = []; new MutationObserver(() => started.push(document.documentElement.dataset.distro)).observe(document.documentElement, { attributeFilter: ["data-distro"] })`);
      // made in the terminal right after a look, so no look of the 2 s takes it before the click: only the last look before the stop can
      await type(page, "echo before-$((1 + 1))\r"); await shows(page, "before-2");
      await page.wait(`T.looks >= ${(await page.run("T.looks")) + 1}`, 8000);
      await type(page, "echo file-$((3 * 3)) > made.txt; echo made-$((2 + 2))\r"); await shows(page, "made-4");
      await page.run(`(() => { const ta = document.getElementById("src"); ta.value = "echo typed-$((40 + 2))\\n"; ta.dispatchEvent(new Event("input")); })()`);
      // within the 250 ms: nothing was written into Debian yet. The keyboard on Ubuntu's button; Fedora clicked in the same turn
      await page.run(`(() => { const b = document.querySelector('#distros [data-d="ubuntu"]'); b.focus(); b.click(); document.querySelector('#distros [data-d="fedora"]').click(); })()`);
      // while it starts: every control of the picker off, the chosen one busy, the page already in Ubuntu's colours
      await page.wait(`[...document.querySelectorAll("#distros button, #distro")].every((c) => c.disabled) && document.querySelector('#distros [data-d="ubuntu"]').getAttribute("aria-busy") === "true"`, 10000)
        .catch(() => { throw new Error("the picker did not say Ubuntu is starting"); });
      assert((await page.run("document.documentElement.dataset.distro")) === "ubuntu", "the colours did not change at once");
      await page.wait("T.distro === 'ubuntu' && T.ready && T.screen().endsWith('⇒')", 120000);
      assert(!(await page.run("started")).includes("fedora"), "a second click while the first was answered started Fedora too: " + await page.run("started"));
      await page.wait(`document.activeElement === document.querySelector('#distros [data-d="ubuntu"]')`, 5000).catch(async () => { throw new Error("after the switch the keyboard is not on Ubuntu's button but on " + await page.run("document.activeElement.dataset.d || document.activeElement.id || document.activeElement.tagName")); });
      assert(!(await page.run("T.screen()")).includes("before-2"), "the terminal still shows what Debian printed");
      for (let i = 0; i < 100 && (await workers()) > one; i++) await sleep(100);
      assert((await workers()) === one, `Debian was not stopped: ${await workers()} workers run, one Linux had ${one}`);
      assert((await state(page)).includes("Installed programs and grey files stay behind."), "the switch did not say what stays behind: " + await state(page));
      assert((await page.run(`document.querySelector('meta[name="theme-color"]').content`)).toLowerCase() === "#300a24", "the browser's bar did not get Ubuntu's colour");
      assert(await page.run(`[...document.querySelectorAll("#distros button, #distro")].every((c) => !c.disabled && c.getAttribute("aria-busy") === "false") && document.getElementById("distro").value === "ubuntu"`), "the picker is still starting, or its menu does not show Ubuntu");
      await type(page, "bash script.sh; cat made.txt\r"); await shows(page, "typed-42"); await shows(page, "file-9");
      assert((await page.run(`localStorage.getItem("bash.distro")`)) === "ubuntu", "the choice is not kept");
      assert((await page.run(`document.querySelector('#distros [data-d="ubuntu"]').getAttribute("aria-pressed")`)) === "true", "Ubuntu's button is not pressed");
      // what stays behind is said before the switch: on each button, and with the menu
      const STAYS = "Starting another distro stops the one that runs; installed programs and grey files stay behind.";
      assert((await page.run(`document.querySelector('#distros [data-d="arch"]').title`)) === "Arch Linux ARM, pacman: a separate community project that brings Arch Linux to ARM computers. " + STAYS, "Arch's button does not say what Arch Linux ARM is, and what stays behind: " + await page.run(`document.querySelector('#distros [data-d="arch"]').title`));
      assert((await page.run(`document.querySelector('#distros [data-d="debian"]').title`)) === "Debian, apt. " + STAYS, "Debian's button does not say what stays behind");
      assert((await page.run(`document.getElementById(document.getElementById("distro").getAttribute("aria-describedby"))?.textContent`)) === STAYS, "the menu does not say what stays behind");
      await type(page, "sleep 300\r"); await sleep(500);
      await pickD(page, "fedora");
      await page.wait(`document.getElementById("ask").open`);
      assert((await page.run(`document.getElementById("ask-text").textContent`)) === "A program is running in the terminal. Start Fedora anyway? The program is stopped.", "the question is not the one about the program");
      await page.shot(shots + "switch-ask.png");
      await click(page, "ask-no");
      assert((await page.run("T.distro")) === "ubuntu", "No did not keep Ubuntu");
      assert((await page.run(`[localStorage.getItem("bash.distro"), document.documentElement.dataset.distro, document.querySelector('#distros [aria-pressed="true"]').dataset.d, document.getElementById("distro").value].join()`)) === "ubuntu,ubuntu,ubuntu,ubuntu", "after No the page does not show Ubuntu");
      // the program still has the terminal: Run says so
      await click(page, "run");
      await page.wait(`document.getElementById("state").textContent.includes("busy")`, 10000).catch(() => { throw new Error("after No the program in the terminal does not run"); });
      await type(page, "\x03"); await sleep(300);
      await page.run("window.oldPage = true; location.reload()");
      await page.wait("!window.oldPage && window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      assert((await page.run("T.distro")) === "ubuntu", "a reload forgot the choice");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a remembered distro that is not offered: Debian, a word why, the files; with another tab's notice, both on the bar
  async gone() {
    const s = await site(), page = await ready(s.url);
    let second = null;
    try {
      await type(page, "echo kept > mine.txt\r"); await sleep(2500);      // the tree's look takes it into the store
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: FIRST });
      // a remembered text that is not an id's shape never reaches the page's colours, even one a distro's id is in
      await page.run(`window.oldPage = true; localStorage.setItem("bash.distro", "Ubuntu"); location.reload()`);
      await page.wait("!window.oldPage && window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      assert((await page.run("window.first")).toLowerCase() === "debian #7b0a32", "a remembered text of another shape reached the page's colours: " + await page.run("window.first"));
      assert((await noticeText(page)) === "The distro you used last is not offered here any more. This is Debian; your files are kept.", "no word why: " + await noticeText(page));
      await page.run(`window.oldPage = true; localStorage.setItem("bash.distro", "gentoo"); location.reload()`);
      await page.wait("!window.oldPage && window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      assert((await page.run("T.distro")) === "debian", "not Debian");
      assert((await page.run("window.first")).toLowerCase() === "gentoo #7b0a32", "a distro theme.css does not know did not start in Debian's colours: " + await page.run("window.first"));
      assert((await page.run(`document.body.innerText`)).includes("The distro you used last (gentoo) is not offered here any more"), "no word why");
      await type(page, "cat mine.txt\r"); await shows(page, "kept");
      second = await page.tab(s.url);      // the same Chrome, so the same storage
      await second.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      // each on a line of its own, as the bar draws them
      const both = await second.run(`document.getElementById("notice").hidden ? "(no notice)" : document.getElementById("notice-text").textContent`), lines = both.split("\n");
      assert(lines.length === 2 && lines[0] === "The distro you used last (gentoo) is not offered here any more. This is Debian; your files are kept." && lines[1].startsWith("This project is open in another tab"), "two notices are not two lines of the bar: " + JSON.stringify(both));
      assert(await second.run(`/^pre/.test(getComputedStyle(document.getElementById("notice-text")).whiteSpace)`), "the bar draws the two notices as one line");
      clean(page);
    } finally { await second?.close(); await page.close(); s.close(); }
  },
  // a distro that does not start (its image refused): the notice says so, the page goes back to the last distro that
  // ran, also after a second failure in a row, and a reload brings it with the files; once a Linux runs again, the
  // failure lines go. In a browser without a service worker (a private window), so bash.started stays empty
  async startfail() {
    if (LIVE) return "SKIPPED: needs a server that refuses an image";
    const { fedora, arch } = JSON.parse(readFileSync(root + "dist/site/version.json", "utf8")).images;
    const s = await site(true, { ["/" + fedora]: root + "out/refused", ["/" + arch]: root + "out/refused" }), page = await openPage("about:blank");
    const failed = (name, n) => page.wait(`!document.getElementById("notice").hidden && document.getElementById("notice-text").textContent.split("\\n").filter((l) => l.includes("could not be started")).length === ${n}
      && document.getElementById("notice-text").textContent.includes("${name} could not be started") && !document.querySelector("#distros button:disabled")`, 60000);
    try {
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete Navigator.prototype.serviceWorker" });
      await page.send("Page.navigate", { url: s.url });
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      assert((await page.run(`localStorage.getItem("bash.started")`)) === null, "bash.started was written where nothing keeps the download");
      await setCode(page, "echo before-the-switch\n");
      await pickD(page, "fedora");
      await failed("Fedora", 1);
      const said = await noticeText(page);
      assert(/^Fedora could not be started \(.+\)\. Reload to go back to Debian; your files are kept\.$/.test(said), "the notice: " + said);
      assert(await page.run(`!document.getElementById("notice-do").hidden`), "the notice has no reload key");
      assert((await shownDistro(page)) === "debian,debian,debian,debian", "after the failure the page does not show Debian everywhere: " + await shownDistro(page));
      await page.shot(shots + "switch-failed.png");
      // a second failure in a row: still Debian, the one that ran last
      await pickD(page, "arch");
      await failed("Arch", 2);
      assert((await shownDistro(page)) === "debian,debian,debian,debian", "after a second failure the page does not show Debian everywhere: " + await shownDistro(page));
      assert((await noticeText(page)).split("\n").every((l) => l.endsWith("Reload to go back to Debian; your files are kept.")), "a failure line does not offer Debian: " + await noticeText(page));
      await page.run("window.oldPage = true"); await click(page, "notice-do");
      await page.wait("!window.oldPage && window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      assert((await page.run("T.distro")) === "debian", "the reload did not start Debian");
      await type(page, "cat script.sh\r"); await shows(page, "echo before-the-switch");
      // two failures again, then Debian chosen: once it runs, the failure lines are gone
      await pickD(page, "fedora"); await failed("Fedora", 1);
      await pickD(page, "arch"); await failed("Arch", 2);
      await pickD(page, "debian");
      await runs(page, "debian");
      assert((await noticeText(page)) === "(no notice)", "the failure lines stayed while Debian runs: " + await noticeText(page));
    } finally { await page.close(); s.close(); }
  },
  // nothing is wider than the window, in both looks, with the longest messages; the five buttons from 1200 px, the menu
  // below that; the menu switches too, and both always show the same
  async widths() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    const texts = [BUSY, `${"n".repeat(61)}.sh changed in the terminal while you typed: your text was kept`];      // a name of 64 characters
    try {
      for (const look of ["b", "a"]) {
        await page.run(`setLook(${JSON.stringify(look)})`);
        for (const w of [1440, 1200, 1199, 1024, 900, 821, 820, 390, 360]) {
          await page.size(w, w > 820 ? 900 : 780, w <= 820); await page.wait(`innerWidth === ${w}`);
          for (const t of texts) {
            const r = await page.run(`(() => { const s = document.getElementById("state"); s.textContent = ${JSON.stringify(t)}; s.dataset.kind = "err";
              const out = [...document.querySelectorAll("header *")].filter((e) => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 0.5).length;
              return [document.documentElement.scrollWidth, document.documentElement.clientWidth, out]; })()`);
            assert(r[0] <= r[1] && !r[2], `${look} at ${w} px: wider than the window with "${t.slice(0, 24)}…": ${r}`);
          }
          assert(await page.run(longestWhole), `${look} at ${w} px: the busy message is cut`);
          // the lines of a switch, the start and what stays behind, are whole too
          for (const t of SWITCHING) assert(await page.run(`(() => { const s = document.getElementById("state"); s.textContent = ${JSON.stringify(t)}; s.dataset.kind = "wait"; return s.scrollHeight <= s.clientHeight + 1; })()`), `${look} at ${w} px: "${t}" is cut`);
          if (w <= 820) assert(await page.run(`Math.abs(document.getElementById("distros").getBoundingClientRect().top - document.getElementById("run").getBoundingClientRect().top) < 12`), `${look} at ${w} px: the menu is not on the row of the keys`);
          const shown = await page.run(`[...document.querySelectorAll("#distros button")].filter((b) => b.offsetParent).length + "/" + !!document.getElementById("distro").offsetParent`);
          assert(shown === (w >= 1200 ? "5/false" : "0/true"), `${look} at ${w} px: the picker shows ${shown} (buttons/menu)`);
        }
      }
      // the menu, with the keyboard: a value with no press of a pointer before it waits for Enter; Enter starts Alpine,
      // the buttons show it too, and the keyboard is back on the menu
      await page.size(1024, 900); await page.wait("innerWidth === 1024");
      await page.run(`(() => { const m = document.getElementById("distro"); m.focus(); m.value = "alpine"; m.dispatchEvent(new Event("change")); })()`);
      assert((await state(page)) === "Press Enter to start Alpine, or Escape to stay on Debian", "a change with no press of a pointer did not wait for Enter: " + await state(page));
      await press(page, "Enter");
      await page.wait("T.distro === 'alpine' && T.ready && T.screen().endsWith('⇒')", 120000);
      assert((await page.run(`document.querySelector('#distros [aria-pressed="true"]').dataset.d + " " + document.getElementById("distro").value + " " + document.activeElement.id`)) === "alpine alpine distro", "the buttons and the menu do not both show Alpine, or the keyboard left the menu");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // text typed while a Linux starts is in the store once it runs, at the page's first start and at a switch. Typed
  // three times in one go right after the starting Linux said what it is (it sets the colours again then), so just
  // before it gets the files, with the 250 ms after the last key still to run
  async keeptyped() {
    const s = await site(), page = await openPage("about:blank");
    const TYPE = `window.typeAt = (text) => new MutationObserver((m, o) => {
      if (document.getElementById("engine")?.textContent !== "Starting Linux…") return;
      o.disconnect();
      const ta = document.getElementById("src");
      for (const i of [1, 2, 3]) { ta.value = text + i + "\\n"; ta.dispatchEvent(new Event("input")); }
    }).observe(document, { subtree: true, attributeFilter: ["data-distro"] });`;      // document: <html> is not there yet at the page's start
    const stored = (text, when) => page.wait(`${idbGet("script.sh")}.then((v) => v === ${JSON.stringify(text)})`, 5000)
      .catch(async () => { throw new Error(`text typed ${when} is not in the store: it holds ${JSON.stringify(await page.run(idbGet("script.sh")))}, the editor ${JSON.stringify(await page.run(`document.getElementById("src").value`))}`); });
    try {
      const { identifier } = (await page.send("Page.addScriptToEvaluateOnNewDocument", { source: TYPE + `typeAt("echo at-start-");` })).result;
      await page.send("Page.navigate", { url: s.url });
      await page.wait("window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      await stored("echo at-start-3\n", "while the page's first Linux started");
      await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });      // the reload below types nothing
      await page.run(`typeAt("echo at-switch-")`);
      await pickD(page, "ubuntu");
      await runs(page, "ubuntu");
      await stored("echo at-switch-3\n", "while Ubuntu started");
      await page.run("window.oldPage = true; location.reload()");
      await page.wait("!window.oldPage && window.T && T.ready && T.screen().endsWith('⇒')", 90000);
      assert((await page.run(`document.getElementById("src").value`)) === "echo at-switch-3\n", "after a reload the editor does not show the text typed while Ubuntu started");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the menu (under 1200 px) with real keys: a value an arrow key brings waits for Enter, and the status line says so;
  // Escape or leaving the menu brings back the distro that runs; nothing starts on the way
  async menukeys() {
    const s = await site(), page = await ready(s.url, { width: 1024, height: 768 });
    try {
      await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await page.run(`window.started = []; new MutationObserver(() => started.push(document.documentElement.dataset.distro)).observe(document.documentElement, { attributeFilter: ["data-distro"] })`);
      const menu = () => page.run(`document.getElementById("distro").value + " " + (document.activeElement.id || document.activeElement.tagName)`);
      const nothingStarted = async (after) => {
        await page.wait(`T.looks >= ${(await page.run("T.looks")) + 1}`, 8000);      // a switch that was started would be under way by now
        assert((await page.run("started.length")) === 0 && (await page.run("T.distro")) === "fedora", `${after} started a distro: ${await page.run("started.join()")}`);
        assert((await page.run(`document.getElementById("distro").value`)) === "fedora", `${after} the menu does not show Fedora, which runs: ` + await menu());
        assert(!(await state(page)).startsWith("Press Enter"), `${after} the status line still says to press Enter`);
      };
      await page.run(`document.getElementById("distro").focus()`);
      await press(page, "ArrowDown");
      assert((await state(page)) === "Press Enter to start Ubuntu, or Escape to stay on Debian", "after ArrowDown the status line says: " + await state(page));
      await press(page, "ArrowDown");
      assert((await state(page)) === "Press Enter to start Fedora, or Escape to stay on Debian", "after a second ArrowDown the status line says: " + await state(page));
      assert((await page.run("started.length")) === 0, "an arrow key started a distro: " + await page.run("started.join()"));
      await press(page, "Enter");
      await runs(page, "fedora", 120000);
      assert((await page.run("started.join()")) === "fedora,fedora", "on the way to Fedora another distro started: " + await page.run("started.join()"));
      assert((await menu()) === "fedora distro", "after the switch the menu or the keyboard is not right: " + await menu());
      await page.run("started.length = 0");
      await press(page, "ArrowDown");
      assert((await page.run(`document.getElementById("distro").value`)) === "arch", "ArrowDown did not move the menu to Arch");
      await press(page, "Escape");
      await nothingStarted("ArrowDown then Escape");
      assert((await menu()) === "fedora distro", "after Escape the keyboard left the menu: " + await menu());
      // back on the distro that runs: nothing to wait for
      await press(page, "ArrowDown", "ArrowUp");
      assert(!(await state(page)).startsWith("Press Enter"), "back on Fedora, which runs, the status line says: " + await state(page));
      await press(page, "ArrowDown", "Tab");
      await nothingStarted("ArrowDown then Tab");
      // a note the status line had before the wait is there again after it
      await type(page, "rm script.sh\r");
      const gone = await page.wait(`(t => t.includes("deleted in the terminal") && t)(document.getElementById("state").textContent)`, 10000);
      await page.run(`document.getElementById("distro").focus()`);
      await press(page, "ArrowDown", "Escape");
      assert((await state(page)) === gone, `after ArrowDown and Escape the status line does not say "${gone}" again: ` + await state(page));
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the menu's open list (F4, Alt+ArrowDown, a press of the mouse) with real keys and a real mouse. The browser takes
  // what is highlighted there also on Escape, with no key the page sees: after the keyboard it waits for Enter on the
  // closed menu; after a press of the mouse (as after a touch) it switches at once
  async menulist() {
    const s = await site(), page = await ready(s.url, { width: 1024, height: 768 });
    try {
      await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await page.run(`window.started = []; new MutationObserver(() => started.push(document.documentElement.dataset.distro)).observe(document.documentElement, { attributeFilter: ["data-distro"] })`);
      const key = async (k, code, modifiers = 0) => { for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code, modifiers }); await sleep(150); };
      const waits = async (after) => {
        await page.wait(`T.looks >= ${(await page.run("T.looks")) + 1}`, 8000);      // a switch that was started would be under way by now
        assert((await page.run("started.length")) === 0 && (await page.run("T.distro")) === "debian", `${after} started a distro: ${await page.run("started.join()")}`);
        assert((await state(page)) === "Press Enter to start Ubuntu, or Escape to stay on Debian", `${after}: the status line says: ` + await state(page));
      };
      const menu = () => page.run(`document.getElementById("distro").value`);
      // (a) F4 opens the list, Escape closes it: nothing starts, the wait line; Escape again puts Debian back
      await page.run(`document.getElementById("distro").focus()`);
      await key("F4", 115); await key("ArrowDown", 40); await key("Escape", 27);
      await waits("F4, ArrowDown, Escape");
      await key("Escape", 27);
      assert((await menu()) === "debian" && !(await state(page)).startsWith("Press Enter"), `Escape on the closed menu did not put Debian back: ${await menu()}, "${await state(page)}"`);
      // (d) a keyboard wait, then a press of the mouse and a pick of the distro that runs: the wait ends, nothing starts
      const mouse = async () => { const r = JSON.parse(await page.run(`JSON.stringify(document.getElementById("distro").getBoundingClientRect())`));
        for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: r.left + r.width / 2, y: r.top + r.height / 2, button: "left", clickCount: 1 }); await sleep(150); };
      await key("ArrowDown", 40);
      assert((await state(page)) === "Press Enter to start Ubuntu, or Escape to stay on Debian", "after ArrowDown the status line says: " + await state(page));
      await mouse(); await key("ArrowUp", 38); await key("Enter", 13);
      await page.wait(`T.looks >= ${(await page.run("T.looks")) + 1}`, 8000);
      assert((await page.run("started.length")) === 0 && (await menu()) === "debian", `a press of the mouse and a pick of Debian started a distro (${await page.run("started.join()")}) or the menu shows ${await menu()}`);
      assert(!(await state(page)).startsWith("Press Enter"), "after a press of the mouse and a pick of Debian, which runs, the status line still says: " + await state(page));
      // (b) Alt+ArrowDown opens it, Enter closes it: the wait line; Enter on the closed menu starts Ubuntu
      await key("ArrowDown", 40, 1); await key("ArrowDown", 40); await key("Enter", 13);
      await waits("Alt+ArrowDown, ArrowDown, Enter");
      await key("Enter", 13);
      await runs(page, "ubuntu", 120000);
      // (c) a press of the mouse opens it: ArrowDown, Enter there starts Ubuntu at once
      await pickD(page, "debian"); await runs(page, "debian");
      await page.run("started.length = 0");
      await mouse(); await key("ArrowDown", 40); await key("Enter", 13);
      await page.wait(`started.includes("ubuntu")`, 3000).catch(async () => { throw new Error(`a press of the mouse, ArrowDown, Enter did not start Ubuntu at once: "${await state(page)}"`); });
      await runs(page, "ubuntu");
      // (e) a touch on the menu, then the change a phone's own picker gives: Fedora starts at once
      await page.run("started.length = 0");
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const m = JSON.parse(await page.run(`JSON.stringify(document.getElementById("distro").getBoundingClientRect())`)), at = { x: m.left + m.width / 2, y: m.top + m.height / 2 };
      await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] }); await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.run(`(() => { const m = document.getElementById("distro"); m.value = "fedora"; m.dispatchEvent(new Event("change")); })()`);
      await page.wait(`started.includes("fedora")`, 3000).catch(async () => { throw new Error(`a touch on the menu and a change did not start Fedora at once: "${await state(page)}"`); });
      await runs(page, "fedora");
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // a Linux that does not answer never leaves the picker dead: no answer to "is a program running?" asks the
  // question; no answer to the last look goes on without it. Either way the new distro runs
  async stuck() {
    const s = await site();
    const page = await rewritten(s.url, "shell.js", ["constructor(vm) { this.#vm = vm; }", "constructor(vm) { this.#vm = vm; (globalThis.shells ??= []).push(this); }"],
      ["async list() {", "async list() { if (globalThis.noList?.has(this)) await new Promise(() => {});"],
      ["async busy() {", "async busy() { if (globalThis.noBusy?.has(this)) await new Promise(() => {});"]);
    const notDead = (id, after) => page.wait(`document.getElementById("ask").open || (T.distro === "${id}" && T.ready && !document.querySelector("#distros button:disabled"))`, 30000)
      .catch(async () => { throw new Error(`${after}: no question and no ${id} after 30 s; the buttons: ` + await page.run(`[...document.querySelectorAll("#distros button")].map((b) => b.dataset.d + (b.disabled ? " off" : "")).join()`) + "; the status line: " + await state(page)); });
    try {
      // (a) Debian answers nothing at all
      await page.run("globalThis.noBusy = globalThis.noList = new Set(shells)");
      await pickD(page, "ubuntu");
      await notDead("ubuntu", "Debian does not answer");
      assert(await page.run(`document.getElementById("ask").open`), "a Linux that does not say whether a program runs was not asked about");
      await click(page, "ask-yes");
      await runs(page, "ubuntu", 60000);
      // (b) Ubuntu answers the question but not the last look (its looks every 2 s hang too, so the queue waits behind one)
      await page.run("globalThis.noList = new Set(shells)");
      await pickD(page, "fedora");
      // the status line says Fedora is starting while the page still waits for Ubuntu's look
      await page.wait(`document.getElementById("state").textContent.startsWith("Starting Fedora")`, 2000).catch(async () => { throw new Error("while the last look waits the status line does not say Fedora is starting: " + await state(page)); });
      await notDead("fedora", "Ubuntu's looks do not answer");
      await runs(page, "fedora", 60000);
      await type(page, "[ -s script.sh ] && echo files-$((2 + 5))\r"); await shows(page, "files-7");
    } finally { await page.close(); s.close(); }
  },
  // a Linux that ended (poweroff): a click on its own button starts it again, and the notice that it ended goes once
  // a Linux runs; also when another distro starts
  async ended() {
    const s = await site(), page = await ready(s.url, { width: 1440, height: 900 });
    const ENDED = "The Linux in this tab ended";
    try {
      await type(page, "sudo poweroff\r");
      await page.wait(`!document.getElementById("notice").hidden && document.getElementById("notice-text").textContent.includes(${JSON.stringify(ENDED)})`, 40000);
      await pickD(page, "debian");
      await runs(page, "debian", 30000).catch(async () => { throw new Error("a click on the button of the Linux that ended did not start it: " + await state(page)); });
      assert((await noticeText(page)) === "(no notice)", "the notice that the Linux ended stayed while Debian runs: " + await noticeText(page));
      await type(page, "sudo poweroff\r");
      await page.wait(`!document.getElementById("notice").hidden && document.getElementById("notice-text").textContent.includes(${JSON.stringify(ENDED)})`, 40000);
      await pickD(page, "ubuntu");
      await runs(page, "ubuntu");
      assert((await noticeText(page)) === "(no notice)", "the notice that Debian ended stayed while Ubuntu runs: " + await noticeText(page));
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the hook before a switch (a debug session ends there): called only after the question, never on No; false stops
  // the switch; awaited while the old Linux still runs
  async hook() {
    const s = await site();
    const page = await rewritten(s.url, "app.js", ["async function beforeSwitch() { await debug.end(late); }", "async function beforeSwitch() { await debug.end(late); return window.hook?.(); }"]);
    try {
      await page.run("window.calls = 0; window.hook = () => { calls++; }");
      await type(page, "sleep 300\r"); await sleep(500);
      await pickD(page, "fedora");
      await page.wait(`document.getElementById("ask").open`, 10000);
      await click(page, "ask-no");
      assert((await page.run("calls")) === 0, "the hook was called before the question was answered, or on No");
      await type(page, "\x03"); await page.wait("T.screen().endsWith('⇒')", 10000);
      await page.run("window.hook = () => { calls++; return false; }");
      await pickD(page, "fedora");
      await page.wait("calls === 1", 10000);
      await page.wait(`T.looks >= ${(await page.run("T.looks")) + 1}`, 8000);      // a switch that went on would be under way by now
      assert((await page.run("T.distro")) === "debian" && (await page.run("T.ready")), "a hook that said false did not stop the switch: " + await page.run("T.distro"));
      assert((await shownDistro(page)) === ",debian,debian,debian" && (await page.run(`!document.querySelector("#distros button:disabled")`)), "after a hook said false the picker does not show Debian: " + await shownDistro(page));
      await page.run(`window.hook = async () => { calls++; await new Promise((ok) => setTimeout(ok, 1000)); window.alive = T.ready && T.distro === "debian"; }`);
      await pickD(page, "ubuntu");
      await runs(page, "ubuntu");
      assert((await page.run("calls")) === 2 && (await page.run("window.alive")) === true, "the hook was not awaited while Debian still ran: " + await page.run("window.alive"));
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // notices about a Linux go once another runs: Fedora's memory note (made to show here, where Fedora gets enough)
  async memnote() {
    const s = await site();
    const page = await rewritten(s.url, "distros.js", ["memTotalKiB < 320000", "memTotalKiB < 1e12"]);
    try {
      await pickD(page, "fedora");
      await runs(page, "fedora");
      assert((await noticeText(page)).startsWith("This browser gave the Linux too little memory for dnf"), "Fedora's memory note did not show: " + await noticeText(page));
      await pickD(page, "debian");
      await runs(page, "debian");
      assert((await noticeText(page)) === "(no notice)", "Fedora's memory note stayed while Debian runs: " + await noticeText(page));
      clean(page);
    } finally { await page.close(); s.close(); }
  },
  // the service worker keeps only a whole answer of an image, and an open-ended Range is the network's to answer
  async keepimage() {
    if (LIVE) return "SKIPPED: fetches an image that is not there";
    const alpine = "/" + JSON.parse(readFileSync(root + "dist/site/version.json", "utf8")).images.alpine;
    const s = await site(), page = await ready(s.url);
    try {
      assert(await page.run("!!navigator.serviceWorker.controller"), "no service worker in control");
      // a link or a request to a made-up image of the distro that runs leaves what is kept as it was (any site can link one)
      const kept = `caches.open("bash-image-v1").then(async (c) => (await c.keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search).sort().join())`;
      await page.wait(`${kept}.then(async (a) => { await new Promise((ok) => setTimeout(ok, 500)); return a.includes("/img/debian-") && a === await ${kept}; })`, 30000);
      const before = await page.run(kept), MADE_UP = "/img/debian-000000000000.bin";
      const tab = await page.tab(s.url + MADE_UP.slice(1));
      await sleep(1000); await tab.close();
      assert((await page.run(kept)) === before, `a link to ${MADE_UP} changed what is kept: ${await page.run(kept)}`);
      const statuses = await page.run(`Promise.all([fetch("${MADE_UP}"), fetch("${MADE_UP}", { headers: { Range: "bytes=0-262143" } })].map((p) => p.then((r) => r.status))).then((s) => s.join())`);
      await sleep(500);
      assert(statuses === "404,404" && (await page.run(kept)) === before, `a fetch of ${MADE_UP} (${statuses}) changed what is kept: ${await page.run(kept)}`);
      const OLD = "/img/alpine-000000000000.bin";
      assert((await page.run(`fetch("${OLD}").then((r) => r.status)`)) === 404, "an image that is not there was answered");
      await sleep(500);      // a put would be a moment after the answer
      assert(!(await page.run(`caches.open("bash-image-v1").then((c) => c.match("${OLD}")).then(Boolean)`)), "a 404 was kept as an image");
      const size = await page.run(`fetch("${alpine}").then((r) => r.arrayBuffer()).then((b) => b.byteLength)`);
      await page.wait(`caches.open("bash-image-v1").then((c) => c.match("${alpine}")).then(Boolean)`, 10000);
      const r = await page.run(`fetch("${alpine}", { headers: { Range: "bytes=1000-" } }).then(async (r) => [r.status, r.headers.get("Content-Range"), (await r.arrayBuffer()).byteLength].join())`);
      assert(r === `206,bytes 1000-${size - 1}/${size},${size - 1000}`, "an open-ended Range was not answered as asked: " + r);
    } finally { await page.close(); s.close(); }
  },
  // every distro boots in the page, shows what it is, and runs a script. Last and slow: each distro's image is
  // fetched for the first time; every wait is for the new page's own Linux (a mark on the old page tells them apart)
  async everydistro() {
    const s = await site(), page = await ready(s.url), took = [];
    try {
      for (const source of [FIRST, SAID]) await page.send("Page.addScriptToEvaluateOnNewDocument", { source });
      const OLD = "/img/alpine-000000000000.bin";      // an older Alpine image, kept whole and as a chunk: the first Alpine request removes both
      const reload = async (id) => {
        await page.run(`window.oldPage = true; localStorage.setItem("bash.distro", ${JSON.stringify(id)}); location.reload()`);
        await page.wait("!window.oldPage && window.T && T.ready && T.screen().endsWith('⇒')", 180000).catch(async () => { throw new Error(`${id}: no prompt in 180 s; the page logged:\n${page.logs.slice(-10).join("\n")}`); });
      };
      const said = () => page.run("window.said.join(' | ')");
      // the service worker's store of images no longer grows (two looks half a second apart agree)
      const settled = `caches.open("bash-image-v1").then(async (c) => { const n = (await c.keys()).length; await new Promise((ok) => setTimeout(ok, 500)); return n > 0 && n === (await c.keys()).length; })`;
      // Help shows each distro's install line, the one the go/no-go test runs, as one list item per distro
      await click(page, "help-btn");
      const items = await page.run(`[...document.querySelectorAll("#installs li")].map((li) => li.innerText)`);
      assert(items.length === DISTROS.length, `Help lists ${items.length} install lines, not ${DISTROS.length}: ${items.join(" | ")}`);
      for (const d of DISTROS) assert(items.includes(`${d.name}, ${d.pm}: ${d.install}`), `Help does not show ${d.name}'s install line "${d.name}, ${d.pm}: ${d.install}"; it shows: ${items.join(" | ")}`);
      await page.run(`document.getElementById("help").close()`);
      for (const id of ["ubuntu", "fedora", "arch", "alpine", "debian"]) {
        const t0 = Date.now(), name = { ubuntu: "Ubuntu", fedora: "Fedora", arch: "Arch", alpine: "Alpine", debian: "Debian" }[id];
        if (id === "alpine") await page.run(`caches.open("bash-image-v1").then((c) => Promise.all([c.put("${OLD}", new Response("old")), c.put("${OLD}?chunk=0", new Response("old"))]))`);
        await reload(id);
        took.push(`${id} ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        // the first start says what it fetches (Debian started before this loop)
        const first = id === "debian" ? "Starting Debian…" : new RegExp(`^Starting ${name}: \\d+ MB the first time, kept for next time$`);
        assert((await page.run("window.said")).some((t) => (typeof first === "string" ? t === first : first.test(t))), `${id}: the status line never said how it starts: ${await said()}`);
        if (id === "alpine") assert(!(await page.run(`caches.open("bash-image-v1").then(async (c) => (await c.keys()).some((r) => r.url.includes("alpine-000000000000")))`)), "an older Alpine image is still kept");
        // kept: the next start fetches no byte of the image
        await page.wait(settled, 30000);
        const before = s.sent?.img;
        await reload(id);
        if (!LIVE) assert(s.sent.img === before, `${id}: the second start fetched ${s.sent.img - before} bytes of the image: it is not kept`);
        assert((await page.run("window.said")).includes(`Starting ${name}…`), `${id}: the second start did not say it plainly: ${await said()}`);
        assert((await page.run("T.distro")) === id, `T.distro is not ${id}`);
        assert((await page.run("document.documentElement.dataset.distro")) === id, `data-distro is not ${id}`);
        // the remembered distro's colours from the first paint, the browser's bar too
        assert((await page.run(`window.first === "${id} " + getComputedStyle(document.documentElement).getPropertyValue("--band").trim()`)), `${id}: the page did not start in its colours: ` + await page.run("window.first"));
        const chip = await page.run(`document.getElementById("engine").textContent`);
        assert(chip.startsWith(name + " ") && / · bash 5\.\d+\.\d+$/.test(chip), `${id}: the chip does not say what runs: ${JSON.stringify(chip)}`);
        assert(await page.run(`JSON.parse(localStorage.getItem("bash.started")).includes(${JSON.stringify(id)})`), `${id}: bash.started does not have it`);
        assert(await page.run(`document.getElementById("notice").hidden`), `${id}: a notice: ` + await page.run(`document.getElementById("notice-text").textContent`));
        await type(page, "clear; echo $(uname -m)-$(id -un)\r"); await shows(page, "aarch64-user");
        await click(page, "run"); await shows(page, "What is your name?");
        await type(page, "\x03");
      }
      clean(page);
      return took.join(", ");
    } finally { await page.close(); s.close(); }
  },
};
// a finger on the middle of an element (touch emulation on): what is there gets the tap, as on a phone
const tap = async (page, id) => {
  const p = JSON.parse(await page.run(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
  await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
  await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};
const dbgView = (page) => page.run("JSON.stringify(T.dbg())").then(JSON.parse);
// a key pressed and let go, as the keyboard does it; text: what it types (Enter, Space activate a button)
const pressKey = async (page, key, code, text) => { for (const type of [text ? "keyDown" : "rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key, code: key === " " ? "Space" : key, windowsVirtualKeyCode: code, ...(type === "keyDown" ? { text } : {}) }); };
// a wait on the debugger that says, when it times out, where the session was
const dbgWait = (page, cond, ms) => page.wait(cond, ms).catch(async (e) => {
  throw new Error(`${e.message}\nT.dbg(): ${await page.run("JSON.stringify(T.dbg())")}\nstatus: ${await state(page)}\nterminal: ${(await page.run("T.screen()")).slice(-600)}`);
});
const LOOP3 = "#!/bin/bash\ntotal=0\nfor n in 1 2 3; do\n  total=$((total + n))\ndone\necho \"total=$total\"\n";
/** One session of LOOP3 (a breakpoint on line 4) on the Linux that runs: Next line, Continue to the breakpoint twice
 *  (the variables as they are there), Stop debugging; it ends looked back at */
async function dbgRound(page, what) {
  await click(page, "debug");
  await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 2`, 30000).catch((e) => { throw new Error(`${what}: ${e.message}`); });
  await click(page, "dbg-next");
  await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 3`, 15000);
  const total = async () => (await dbgView(page)).rows.find((r) => r.name === "total")?.value;
  for (const want of ["0", "1"]) {
    await click(page, "dbg-cont");
    await dbgWait(page, `T.dbg().state === "stopped" && T.dbg().line === 4 && T.dbg().rows.some((r) => r.name === "total" && r.value === "${want}")`, 15000)
      .catch(async (e) => { throw new Error(`${what}: at the breakpoint total is not ${want} but ${await total()}: ${e.message}`); });
  }
  await click(page, "debug");      // Stop debugging
  await dbgWait(page, `T.dbg().state === "ended"`, 15000);
  await page.wait("T.screen().endsWith('⇒')", 10000);
}

const want = process.argv.slice(2).filter((a) => a !== "all");
let failed = 0;
for (const name of want.length ? want : Object.keys(SCENARIOS)) {
  const t0 = Date.now();
  try {
    const note = await SCENARIOS[name]();
    console.log(`ok   [${name}] ${((Date.now() - t0) / 1000).toFixed(1)} s${note ? "  " + note : ""}`);
  } catch (e) { failed++; console.log(`FAIL [${name}] ${e.message}`); }
}
console.log(failed ? `${failed} scenario(s) failed` : "all scenarios passed");
process.exit(failed ? 1 : 0);
