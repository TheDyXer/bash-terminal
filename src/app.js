// The page: an editor for the project's files, the Run key, and a terminal on the Linux in this tab.
// What is asked of the Linux is in shell.js; this file is the DOM around it.
import { EXAMPLES } from "./examples.js";
import { Shell, NAME, isScript } from "./shell.js";
import { XTERM, XTERM_FIT } from "./build.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const STORE = "bash.v1";
const LINE = 21;                 // height of one editor line in px; the CSS has the same number as --lh
const HELLO = '#!/bin/bash\n\necho "Hello!"\n';
const READY = "Ready. Press Run (F9), or type in the terminal";
const countLines = (s) => { let n = 1; for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", i + 1)) n++; return n; };
const count = (name) => { try { window.umami?.track(name); } catch { /* a blocker, or offline: nothing is counted */ } };

// ---------- state ----------
const fresh = (files) => ({ files: files.map((f) => ({ name: f.name, text: f.text })), cur: 0, bottom: 0 });
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE));
    if (s && Array.isArray(s.files) && s.files.length && s.files.every((f) => f && NAME.test(f.name) && typeof f.text === "string")) {
      return { files: s.files.map((f) => ({ name: f.name, text: f.text })), cur: Math.min(Math.max(0, s.cur | 0), s.files.length - 1), bottom: +s.bottom || 0 };
    }
  } catch { /* nothing kept, or storage is switched off */ }
  return fresh(EXAMPLES[0].files);
}
let st = load();
let shell = null, pty = null, term = null;      // the Linux side, once it runs
let marks = new Map();                           // file name -> Map(line -> what bash -n said)
let lines = 1, charW = 8, lastScript = "";
const file = () => st.files[st.cur];

let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORE, JSON.stringify(st)); } catch { /* storage full or off: the code stays in the tab */ }
    push();
  }, 250);
}
function setState(text, kind) { if ($("state").textContent !== text) $("state").textContent = text; $("state").dataset.kind = kind || "idle"; }
function chip(text, kind) { $("engine").textContent = text; $("engine").dataset.kind = kind; }
function notice(text, reload) { $("notice-text").textContent = text; $("notice-do").hidden = !reload; $("notice").hidden = false; }
function fail(e) { setState(String(e && e.message || e), "err"); }
let problem = "", busy = false;      // what bash -n says about the open script; whether the "terminal is busy" message is up
function settle() { busy = false; if (problem) setState(problem, "err"); else setState(READY); }
function ask(text, yes) {
  const d = $("ask");
  $("ask-text").textContent = text; $("ask-yes").textContent = yes;
  d.returnValue = "";
  d.showModal();
  return new Promise((ok) => d.addEventListener("close", () => ok(d.returnValue === "yes"), { once: true }));
}

// ---------- the files in the Linux: written as they change, and bash's own word on the open script ----------
let pushes = 0;
async function push() {
  if (!shell) return;
  const mine = ++pushes, f = file();
  try {
    await shell.sync(st.files);
    const found = isScript(f.name) ? await shell.check(f.name) : [];
    if (mine !== pushes) return;      // typed on meanwhile: the newer answer counts
    marks = new Map([[f.name, new Map(found.map((d) => [d.line, d.msg]))]]);
    renderGutter();
    problem = found[0] ? `${f.name}, line ${found[0].line}: ${found[0].msg}` : "";
    settle();
  } catch (e) { fail(e); }
}

// ---------- file tabs ----------
function renderTabs() {
  $("tabs").innerHTML = st.files.map((f, i) =>
    `<div class="tab${i === st.cur ? " on" : ""}" role="tab" aria-selected="${i === st.cur}" tabindex="0" data-i="${i}" title="Double-click to rename">` +
    `<span class="nm">${esc(f.name)}</span>` +
    (st.files.length > 1 ? `<button class="tx" data-close="${i}" aria-label="Delete ${esc(f.name)}" title="Delete this file">×</button>` : "") + "</div>").join("");
  const name = target();
  $("run").title = name ? `Save the files into the Linux and type "bash ${name}" into the terminal` : "No script to run: a script's name ends in .sh";
}
function openFile(i) {
  if (i === st.cur) return;
  st.cur = i;
  renderTabs(); loadEditor(); save();
}
function rename(i) {
  const tab = $("tabs").querySelector(`.tab[data-i="${i}"] .nm`), old = st.files[i].name;
  if (!tab) return;
  tab.outerHTML = `<input class="rn" value="${esc(old)}" aria-label="File name" spellcheck="false">`;
  const inp = $("tabs").querySelector(".rn");
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    const name = inp.value.trim();
    if (keep && name && name !== old) {
      if (!NAME.test(name)) setState("A file name has letters, digits, dots, - and _ and no spaces: backup.sh, names.txt", "err");
      else if (st.files.some((f, k) => k !== i && f.name === name)) setState(`There already is a file called ${name}`, "err");
      else { st.files[i].name = name; marks.delete(old); problem = ""; settle(); save(); }
    }
    renderTabs(); renderGutter();
  };
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") finish(true); else if (e.key === "Escape") finish(false); e.stopPropagation(); });
  inp.addEventListener("blur", () => finish(true));
  inp.focus(); inp.select();
}
function addFile(name, text) {
  const at = st.files.findIndex((f) => f.name === name);
  if (at >= 0) st.files[at].text = text; else st.files.push({ name, text });
  return at >= 0 ? at : st.files.length - 1;
}
function replaceProject(files) {
  st = Object.assign(fresh(files), { bottom: st.bottom });
  marks = new Map(); lastScript = ""; problem = "";
  renderTabs(); loadEditor(); save();
  settle();
}
$("tabs").addEventListener("click", async (e) => {
  const close = e.target.closest("[data-close]"), tab = e.target.closest(".tab[data-i]");
  if (e.target.closest(".rn")) return;
  if (close) {
    const i = +close.dataset.close, name = st.files[i].name;
    if (!(await ask(`Delete ${name}? Its text is gone for good.`, "Delete file"))) return;
    st.files.splice(i, 1);
    st.cur = Math.min(st.cur > i ? st.cur - 1 : st.cur, st.files.length - 1);
    renderTabs(); loadEditor(); save();
  } else if (tab) openFile(+tab.dataset.i);
});
// the + sits next to the tab list, not in it: a list of tabs holds tabs only (screen readers count them)
$("add").addEventListener("click", () => {
  let n = 2;
  while (st.files.some((f) => f.name === `script${n}.sh`)) n++;
  st.cur = addFile(`script${n}.sh`, "#!/bin/bash\n\n");
  renderTabs(); loadEditor(); save();
  rename(st.cur);
});
$("tabs").addEventListener("dblclick", (e) => { const tab = e.target.closest(".tab[data-i]"); if (tab && !e.target.closest(".tx")) rename(+tab.dataset.i); });
$("tabs").addEventListener("keydown", (e) => {
  const tab = e.target.closest(".tab[data-i]");
  if (!tab || e.target !== tab) return;
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openFile(+tab.dataset.i); }
  else if (e.key === "F2") { e.preventDefault(); rename(+tab.dataset.i); }
});
$("new-btn").addEventListener("click", async () => {
  if (await ask("Start an empty project? The text in all tabs is removed.", "Start empty project")) replaceProject([{ name: "script.sh", text: HELLO }]);
});
$("examples").innerHTML = '<option value="">Examples…</option>' + EXAMPLES.map((x) => `<option value="${x.id}">${esc(x.title)}</option>`).join("");
$("examples").addEventListener("change", async (e) => {
  const x = EXAMPLES.find((y) => y.id === e.target.value);
  e.target.value = "";
  if (x && (await ask(`Load the example "${x.title}"? The text in all tabs is replaced.`, "Load example"))) replaceProject(x.files);
});
$("open-btn").addEventListener("click", () => $("open-in").click());
$("open-in").addEventListener("change", async (e) => {
  let last = -1;
  for (const f of e.target.files) {
    if (f.size > 1 << 20) { setState(`${f.name} is larger than 1 MB: the tabs are for scripts and small text files`, "err"); continue; }
    const name = f.name.replace(/[^\w.-]/g, "_").replace(/^[^A-Za-z0-9_]/, "_").slice(0, 64);       // a name the tab bar and the Linux both take
    last = addFile(name, (await f.text()).replace(/\r\n?/g, "\n"));
  }
  e.target.value = "";
  if (last < 0) return;
  st.cur = last;
  renderTabs(); loadEditor(); save();
});
$("save-btn").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([file().text], { type: "text/plain" }));
  a.download = file().name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ---------- editor: a see-through textarea over the coloured copy of the text ----------
// comment | string | $variable | word of the language | number. A # opens a comment only at the start of a word.
// shortcut: here-documents are coloured as code; give them a rule when somebody minds.
const HL = /((?<![^\s;(|&])#[^\n]*)|("(?:[^"\\]|\\[\s\S])*"?|'[^']*'?)|(\$(?:\{[^}\n]*\}?|[A-Za-z_]\w*|[0-9@#?*!$-]))|(?<![\w$.\/-])(if|then|elif|else|fi|for|while|until|do|done|case|esac|in|function|select|return|break|continue|exit|local|export|readonly|declare|source|shift|read|echo|printf|test|trap|set|unset)(?![\w.\/-])|(?<![\w.])(\d+)(?![\w.])/g;
function highlight(text) {
  let out = "", last = 0, m;
  HL.lastIndex = 0;
  while ((m = HL.exec(text))) {
    out += esc(text.slice(last, m.index)) + `<i class="${m[1] ? "c" : m[2] ? "s" : m[3] ? "p" : m[4] ? "k" : "n"}">${esc(m[0])}</i>`;
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}
function loadEditor() {
  $("src").value = file().text;
  lines = countLines(file().text);
  if (isScript(file().name)) lastScript = file().name;
  paint();
  $("ed").scrollTop = 0; $("ed").scrollLeft = 0;
}
function paint() {
  $("hl").innerHTML = highlight(file().text) + "\n";
  renderGutter();
}
function renderGutter() {
  const mk = marks.get(file().name);
  let html = "";
  for (let i = 1; i <= lines; i++) html += mk && mk.has(i) ? `<div class="ln error" title="${esc(mk.get(i))}">${i}</div>` : `<div class="ln">${i}</div>`;
  $("lines").innerHTML = html;
}
// keeps the caret in view: the textarea is as big as the text, so it is the box around it that scrolls
function followCaret() {
  const ta = $("src"), ed = $("ed"), before = ta.value.slice(0, ta.selectionStart), gw = $("gut").offsetWidth;
  const y = (countLines(before) - 1) * LINE, x = gw + 12 + (before.length - before.lastIndexOf("\n") - 1) * charW;
  if (y < ed.scrollTop) ed.scrollTop = y;
  else if (y + 3 * LINE > ed.scrollTop + ed.clientHeight) ed.scrollTop = y + 3 * LINE - ed.clientHeight;
  if (x - 3 * charW < ed.scrollLeft + gw) ed.scrollLeft = Math.max(0, x - gw - 6 * charW);
  else if (x + 3 * charW > ed.scrollLeft + ed.clientWidth) ed.scrollLeft = x + 6 * charW - ed.clientWidth;
}
$("src").addEventListener("input", () => {
  const ta = $("src"), f = file();
  if (ta.value === f.text) return;
  f.text = ta.value; lines = countLines(ta.value);
  marks.delete(f.name);    // bash's messages no longer match this text
  paint(); save(); followCaret();
});
function typeText(t) {
  const ta = $("src");
  if (document.execCommand && document.execCommand("insertText", false, t)) return;      // keeps Ctrl+Z working
  ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, "end");
  ta.dispatchEvent(new Event("input"));
}
let tabOut = false;      // Esc, then Tab: leave the editor with the keyboard
$("src").addEventListener("keydown", (e) => {
  const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
  if (e.key === "Tab" && plain && !tabOut) { e.preventDefault(); typeText("  "); }
  else if (e.key === "Enter" && plain) {      // a new line starts where this one does
    const ta = e.target, before = ta.value.slice(0, ta.selectionStart), indent = /^[ \t]*/.exec(before.slice(before.lastIndexOf("\n") + 1))[0];
    if (indent) { e.preventDefault(); typeText("\n" + indent); }
  }
  tabOut = e.key === "Escape";
});

// ---------- Run and Stop ----------
// the open tab when it is a script; else the script that was open last; else the first one there is
function target() {
  if (isScript(file().name)) return file().name;
  return (st.files.find((f) => f.name === lastScript) || st.files.find((f) => isScript(f.name)))?.name || "";
}
async function run() {
  if (!shell || !pty) return setState("The Linux is not up: wait for the green dot, or reload the page if it ended", "wait");
  const name = target();
  if (!name) return setState("No script to run: give a file a name that ends in .sh", "err");
  try {
    await shell.sync(st.files);
    if ((await shell.run(name)).busy) { busy = true; return setState("The terminal is busy with a program. End it (Stop, or Ctrl+C in the terminal), then press Run again", "err"); }
    settle();
    term.focus();      // what the script asks for is typed there
    count("Run");
  } catch (e) { fail(e); }
}
$("run").addEventListener("click", run);
$("stop").addEventListener("click", () => { pty?.write("\x03"); term?.focus(); if (busy) settle(); });
document.addEventListener("keydown", (e) => { if (e.key === "F9" && !e.repeat) { e.preventDefault(); run(); } });

// ---------- the terminal: xterm.js on a login shell of the Linux ----------
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const termTheme = () => ({ background: css("--con-bg"), foreground: css("--con-ink"), cursor: css("--con-ink"), selectionBackground: "rgba(131, 169, 255, .35)" });
async function openShell() {
  const mine = pty = await shell.open(term.cols, term.rows);
  // xterm says when it has drawn a piece; only then the next one is read, so a flood slows the program and not the page
  mine.output.pipeTo(new WritableStream({ write: (bytes) => new Promise((ok) => term.write(bytes, ok)) })).catch(() => {});
  const again = () => { if (pty === mine) { pty = null; term.write("\r\n\x1b[2m[the shell ended; here is a new one]\x1b[0m\r\n"); openShell().catch(fail); } };
  mine.ended.then(again, again);
}
async function startTerminal() {
  const [{ Terminal }, { FitAddon }] = await Promise.all([import(XTERM), import(XTERM_FIT)]);
  term = new Terminal({ fontFamily: css("--mono"), fontSize: document.documentElement.classList.contains("phone") ? 12.5 : 13.5, lineHeight: 1.15, cursorBlink: true, scrollback: 5000, theme: termTheme() });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open($("term"));
  fit.fit();
  // F9 belongs to the page. Ctrl+V pastes, and Ctrl+C copies when something is selected, as on Windows; else they are the terminal's.
  term.attachCustomKeyEventHandler((e) => !(e.key === "F9" || (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === "v" || (e.key === "c" && term.hasSelection())))));
  await openShell();
  term.onData((d) => { pty?.write(d); if (busy) settle(); });      // the visitor is dealing with the program: the message has done its job
  term.onResize(({ cols, rows }) => pty?.resize(cols, rows));
  new ResizeObserver(() => { if ($("term").clientHeight > 20) fit.fit(); }).observe($("term"));
  new MutationObserver(() => { term.options.theme = termTheme(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}
/** What the terminal shows, as text: for the tests. */
const screen = () => { const b = term.buffer.active, out = []; for (let i = 0; i < b.length; i++) out.push(b.getLine(i).translateToString(true)); return out.join("\n").trimEnd(); };

// The service worker keeps what is downloaded (sw.js). On a first visit it gets a moment to take over before the
// Linux is fetched, so that visit's megabytes are kept. The page's own files came before it was there: they are
// asked for once more, through it. No worker (a private window): the page works the same and downloads again next time.
async function keepDownloads() {
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("/sw.js");
    if (navigator.serviceWorker.controller) return;
    await Promise.race([new Promise((ok) => navigator.serviceWorker.addEventListener("controllerchange", ok, { once: true })), new Promise((ok) => setTimeout(ok, 3000))]);
    const mine = performance.getEntriesByType("resource").map((r) => new URL(r.name)).filter((u) => u.origin === location.origin && u.pathname.startsWith("/b/")).map((u) => u.pathname);
    for (const path of [location.pathname, "/icon.svg", ...mine]) fetch(path).catch(() => {});
  } catch (e) { console.warn("no service worker: downloads are not kept between visits", e); }
}

async function boot() {
  chip("Starting…", "boot");
  await keepDownloads();
  try {
    const { startLinux } = await import("./vm.js");
    const vm = await startLinux((stage) => chip(stage, "boot"), (why) => { shell = pty = null; chip("Linux ended", "off"); notice(`The Linux in this tab ended (${why}). Your tabs are kept; reload the page to start a new one.`, true); });
    const said = await vm.exec("bash", ["-c", 'echo "Debian $(cat /etc/debian_version) · bash ${BASH_VERSION%%(*}"']);
    shell = new Shell(vm);
    await startTerminal();
    chip(said.stdout.trim() || "Linux", "ok");
    settle();
    push();
  } catch (e) {
    chip("Not running", "off");
    setState("The editor works; the Linux does not run", "err");
    notice(e && e.unsupported ? `This browser cannot run the Linux: ${e.message}.` : `The Linux did not start: ${e && e.message || e}.`, !(e && e.unsupported));
  }
}

// ---------- height of the terminal ----------
const maxBottom = () => Math.max(120, $("app").clientHeight - 120);
// the bar between the two halves tells screen readers where it is, also before anybody has moved it
function sayBottom() {
  for (const [k, v] of [["aria-valuenow", document.querySelector(".bottom").offsetHeight], ["aria-valuemin", 80], ["aria-valuemax", maxBottom()]]) $("split").setAttribute(k, v);
}
function setBottom(px) {
  st.bottom = Math.round(Math.min(maxBottom(), Math.max(80, px)));
  $("app").style.setProperty("--bottom", st.bottom + "px");
  sayBottom();
}
$("split").addEventListener("pointerdown", (e) => {
  const split = $("split"), from = e.clientY, was = document.querySelector(".bottom").offsetHeight;
  split.setPointerCapture(e.pointerId);
  const move = (m) => setBottom(was + from - m.clientY);
  split.addEventListener("pointermove", move);
  split.addEventListener("pointerup", () => { split.removeEventListener("pointermove", move); save(); }, { once: true });
});
$("split").addEventListener("keydown", (e) => {
  const d = e.key === "ArrowUp" ? 24 : e.key === "ArrowDown" ? -24 : 0;
  if (d) { e.preventDefault(); setBottom(document.querySelector(".bottom").offsetHeight + d); save(); }
});

// ---------- help, messages ----------
$("help-btn").addEventListener("click", () => $("help").showModal());
$("engine").addEventListener("click", () => $("help").showModal());
$("notice-x").addEventListener("click", () => { $("notice").hidden = true; });
$("notice-do").addEventListener("click", () => location.reload());

// ---------- start ----------
{
  const probe = document.createElement("span");
  probe.textContent = "0".repeat(50);
  $("hl").append(probe);
  charW = probe.getBoundingClientRect().width / 50 || 8;
}
if (st.bottom) setBottom(st.bottom); else sayBottom();
renderTabs(); loadEditor();
window.T = { screen, get term() { return term; }, get ready() { return !!pty; } };      // for tests/browser.mjs
boot();
