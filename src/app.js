// The page: the file tree of ~/project, an editor for its files, the Run key, and a terminal on the Linux in this tab.
// What is asked of the Linux is in shell.js, the rules of the folder in project.js; this file is the DOM around them.
import { EXAMPLES } from "./examples.js";
import { Shell, isScript } from "./shell.js";
import { kept, compare, isText, fromV1, okPath, MAX_FILE } from "./project.js";
import { openStore } from "./store.js";
import { createTree } from "./tree.js";
import { XTERM, XTERM_FIT } from "./build.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const STATE = "bash.v2", V1 = "bash.v1";
const LINE = 21;                 // height of one editor line in px; the CSS has the same number as --lh
const LOOK = 2000;               // ms between two looks at ~/project
const HELLO = '#!/bin/bash\n\necho "Hello!"\n';
const READY = "Ready. Press Run (F9), or type in the terminal";
const MISSING = "~/project is missing in the terminal: your files here were kept";
const PUT_BACK = "~/project was missing in the terminal: your files were put back";
const UNREADABLE = "~/project cannot be read in the terminal: your files here were kept";
const clashed = (path) => `${path} changed in the terminal while you typed: your text was kept`;
const WHY = { size: "larger than 1 MB", binary: "not a text file", name: "its name has characters the page does not handle", full: "the project is over 5 MB" };
const notKept = (path, why) => `${path} is not kept and cannot be opened here: use the terminal (${WHY[why]})`;
const asFiles = (x) => x.files.map((f) => ({ path: f.name, text: f.text }));      // examples.js names them as version 1 did
const countLines = (s) => { let n = 1; for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", i + 1)) n++; return n; };
const count = (name) => { try { window.umami?.track(name); } catch { /* a blocker, or offline: nothing is counted */ } };

// ---------- state ----------
// files: the browser's copy of ~/project (path -> text, or null for a folder), what the store holds.
// known: a file as the page last read or wrote it in the Linux ({ size, mtime, seen }); dirty: typed, not yet written there.
let st = { open: [], cur: "", bottom: 0 };      // kept as bash.v2
let store = null, files = new Map();
const known = new Map(), dirty = new Set();
const odd = new Map();      // path -> "binary" | "size": kept by its listed size, but its bytes said otherwise
let listing = [], grey = new Map();      // what the last look saw: the tree shows it
let linked = false;      // the Linux has the project (restore is done)
let folder = "";         // ~/project's id as last listed: another id means it was made again
let missing = false, unreadable = false, holding = false, warned = false;
let shell = null, pty = null, term = null;      // the Linux side, once it runs
let marks = new Map();                           // path -> Map(line -> what bash -n said)
let lines = 1, charW = 8, lastScript = "";
const text = () => (typeof files.get(st.cur) === "string" ? files.get(st.cur) : "");
const tree = createTree($("files"), { open: openPath });

function saveState() { try { localStorage.setItem(STATE, JSON.stringify(st)); } catch { /* storage full or off: the tabs stay as they are */ } }
function setState(text, kind) { if ($("state").textContent !== text) $("state").textContent = text; $("state").dataset.kind = kind || "idle"; }
function chip(text, kind) { $("engine").textContent = text; $("engine").dataset.kind = kind; }
function notice(text, reload) { $("notice-text").textContent = text; $("notice-do").hidden = !reload; $("notice").hidden = false; }
function fail(e) { setState(String(e && e.message || e), "err"); }
// what bash -n says about the open script; what a look or a failed write had to say (stays until the visitor types); whether the "terminal is busy" message is up
let problem = "", note = "", noteKind = "wait", busy = false;
function settle() { busy = false; if (note) setState(note, noteKind); else if (problem) setState(problem, "err"); else setState(READY); }
function say(text, kind = "wait") { note = text; noteKind = kind; settle(); }
function ask(text, yes) {
  const d = $("ask");
  $("ask-text").textContent = text; $("ask-yes").textContent = yes;
  d.returnValue = "";
  d.showModal();
  return new Promise((ok) => d.addEventListener("close", () => ok(d.returnValue === "yes"), { once: true }));
}
function draw() { tree.render(listing, { current: st.cur, grey }); }

// ---------- the browser's copy ----------
// the store's writes never fail; when the browser refused one, the files live in memory only, and that is said once
function stored(done) {
  return done.then(() => { if (!store.lasting && !warned) { warned = true; notice("This browser does not keep files for this site. Your project lives as long as this tab."); } });
}
function keep(path, text) { files.set(path, text); return stored(store.put(path, text)); }
function drop(path) { files.delete(path); return stored(store.del(path)); }

// Only one tab keeps the project: two would each write their own Linux's folder into the same store. The first tab
// holds the lock as long as it lives; another starts from the stored project and keeps its changes in memory only.
// No Web Locks (an old browser): every tab keeps, as before.
const firstTab = () => new Promise((ok) => {
  if (!navigator.locks) return ok(true);
  navigator.locks.request("bash-project", { ifAvailable: true }, (lock) => { ok(!!lock); return lock && new Promise(() => {}); }).catch(() => ok(true));
});
async function loadProject() {
  store = await openStore();
  files = await store.all();
  if (!(await firstTab())) {
    store = await openStore({ open() { throw new Error("another tab keeps the project"); } });      // memory only
    for (const [p, t] of files) store.put(p, t);
    warned = true;
    notice("This project is open in another tab. What you change here is not kept.");
  }
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STATE)); } catch { /* nothing kept, or storage is switched off */ }
  if (!files.size) {
    let old = null;
    try { old = fromV1(JSON.parse(localStorage.getItem(V1))); } catch { /* not there or not readable: it stays as it is */ }
    const start = old || { files: asFiles(EXAMPLES[0]), cur: EXAMPLES[0].files[0].name };
    await Promise.all(start.files.map((f) => keep(f.path, f.text)));
    // version 1's copy goes only when the new store holds its files for good
    if (old && store.lasting) try { localStorage.removeItem(V1); } catch { /* it stays; the store is read first next time */ }
    saved = { open: start.files.map((f) => f.path), cur: start.cur, bottom: saved?.bottom };
  }
  const open = Array.isArray(saved?.open) ? [...new Set(saved.open)].filter((p) => typeof files.get(p) === "string") : [];
  if (!open.length) { const first = [...files.keys()].find((p) => typeof files.get(p) === "string"); if (first) open.push(first); }
  st = { open, cur: open.includes(saved?.cur) ? saved.cur : open[0] || "", bottom: +saved?.bottom || 0 };
  listing = [...files].map(([path, t]) => ({ path, dir: t === null }));      // until the Linux is up, the tree is the browser's copy
}

// ---------- the Linux's folder ----------
// One thing at a time between the page and ~/project: a look, writing typed text, a restore, a replace. So a look
// never holds a listing taken before a write of the page had finished.
let chain = Promise.resolve();
const serial = (go) => (chain = chain.then(go).catch(fail));

/** Typed text into the Linux (and the store). The Linux not up yet: the store only, and restore brings it there.
 *  A write that failed stays on the status line until a write of that file works, or the visitor types. */
async function writeOut(path) {
  const t = files.get(path);
  if (typeof t !== "string") { dirty.delete(path); return; }
  keep(path, t);
  if (!shell || !linked) return;
  const failed = `Could not write ${path} into the Linux:`;
  try {
    const r = await shell.write(path, t);
    known.set(path, { size: r.size, mtime: r.mtime, seen: r.mtime });      // so the next look reads it once more, and finds the same text
    if (files.get(path) === t) dirty.delete(path);
    if (note.startsWith(failed)) say("");
  } catch (e) { say(`${failed} ${e && e.message || e}`, "err"); }
}
/** The Linux gets the files. known then holds them as they are there, before the terminal can change them: a file
 *  typed in from now on, and changed in the terminal too, is a clash; one only typed in is not. -> the listing after */
async function restore(list) {
  await shell.restore(list);
  const found = await shell.list(), sent = new Map(list.map((f) => [f.path, f.text]));
  for (const e of found.entries) if (!e.dir && typeof sent.get(e.path) === "string") known.set(e.path, { size: e.size, mtime: e.mtime, seen: found.now });
  folder = found.id;
  return found;
}
/** ~/project went missing in the terminal (removed, moved away, made again): that never means "these files were
 *  deleted". What the page has and the folder lacks goes back, with the page's text; what is listed is left to the
 *  compare with the known it had, so a file changed in a moved folder is read, not overwritten. -> the listing after */
async function putBack(found) {
  const listed = new Set(found.entries.map((e) => e.path));
  const back = [...files].filter(([p]) => !listed.has(p)).map(([path, t]) => ({ path, text: t }));
  const after = await restore(back);
  missing = false;
  if (back.length) say(PUT_BACK); else if (note === MISSING) say("");
  return after;
}
/** Before the page writes into ~/project: a folder that went missing gets the project back first. */
async function ensureFolder() {
  if (missing) await putBack(await shell.list().catch((e) => { if (e.missing) return { entries: [] }; throw e; }));
}
let flushTimer = 0;
function later() { clearTimeout(flushTimer); flushTimer = setTimeout(flush, 250); }
function flush() {
  clearTimeout(flushTimer);
  // the store gets typed text now, not when the chain gets to it behind a long look
  if (store) for (const p of dirty) if (typeof files.get(p) === "string") keep(p, files.get(p));
  if (holding) return Promise.resolve();
  return serial(async () => {
    if (shell && linked) await ensureFolder();
    const todo = [...dirty];
    for (const p of todo) await writeOut(p);
    if (todo.length) check();
  });
}

/** A look at ~/project: what changed there comes into the page, and the tree shows the folder as it is. */
async function look() {
  if (!shell) return;
  let found;
  try {
    found = await shell.list();
    if (missing || found.id !== folder) found = await putBack(found);
  } catch (e) {      // nothing here changes: a folder that cannot be listed never means "these files were deleted"
    if (e && e.missing) { if (!missing) { missing = true; say(MISSING); } }
    else if (!unreadable) { unreadable = true; say(UNREADABLE); }
    return;
  }
  if (unreadable) { unreadable = false; if (note === UNREADABLE) say(""); }
  const why = kept(found.entries), at = new Map(found.entries.map((e) => [e.path, e]));
  const { read, gone, clash } = compare(found.entries.filter((e) => !e.dir && why.get(e.path) === ""), known, dirty);
  const had = new Map(read.map((p) => [p, files.get(p)]));      // not dirty: what the Linux had when the page last knew
  let changed = false;
  for (const p of read) {
    try {
      const bytes = await shell.read(p), e = at.get(p);
      known.set(p, { size: e.size, mtime: e.mtime, seen: found.now });
      const bad = bytes.length > MAX_FILE ? "size" : isText(bytes) ? "" : "binary";      // larger: it grew after the listing
      const t = bad ? null : new TextDecoder().decode(bytes);
      if (dirty.has(p)) {      // typed while it was read: the typed text stays and is written with the next flush
        if (t !== had.get(p)) say(clashed(p));
        continue;
      }
      if (bad) {
        odd.set(p, bad);
        if (files.has(p)) drop(p);
        if (closeTab(p)) say(notKept(p, bad));
        continue;
      }
      odd.delete(p);
      if (files.get(p) !== t) { keep(p, t); if (p === st.cur) { showText(); changed = true; } }
    } catch { /* gone between the listing and the reading, or the like: skipped, the next look sees it again */ }
  }
  for (const p of gone) {
    if (dirty.has(p)) continue;      // typed in while the look read: see below
    known.delete(p); odd.delete(p);
    if (files.has(p)) drop(p);
    if (closeTab(p)) say(why.get(p) ? notKept(p, why.get(p)) : `${p} was deleted in the terminal`);
  }
  // typed in a file that the terminal changed, removed or made larger than the page keeps: the typed text wins
  const both = new Set(clash);
  for (const p of dirty) if (known.has(p) && (!at.has(p) || why.get(p) === "size")) both.add(p);
  for (const p of both) { say(clashed(p)); await writeOut(p); }
  // folders are kept too, so an empty one comes back after a reload
  const dirs = new Set(found.entries.filter((e) => e.dir && why.get(e.path) === "").map((e) => e.path));
  for (const [p, t] of files) if (t === null && !dirs.has(p)) drop(p);
  for (const p of dirs) if (!files.has(p)) keep(p, null);
  listing = found.entries;
  grey = new Map([...why].filter(([, w]) => w));
  for (const [p, w] of odd) grey.set(p, w);
  draw();
  if (changed) check();
}
let looking = false;
setInterval(() => {
  if (document.hidden || !linked || !pty || looking) return;
  looking = true;
  serial(look).then(() => { looking = false; });
}, LOOK);

// bash's own word on the open script
let checks = 0;
async function check() {
  const p = st.cur, mine = ++checks;
  if (!shell || !linked || dirty.has(p)) return;
  try {
    const found = p && isScript(p) ? await shell.check(p) : [];
    if (mine !== checks || dirty.has(p)) return;      // typed on meanwhile, or another tab: the newer answer counts
    marks = new Map([[p, new Map(found.map((d) => [d.line, d.msg]))]]);
    renderGutter();
    problem = found[0] ? `${p}, line ${found[0].line}: ${found[0].msg}` : "";
    settle();
  } catch (e) { fail(e); }
}

/** New and Examples: everything in ~/project goes, the files given take its place. */
function replaceProject(list) {
  return serial(async () => {
    if (shell && linked) await shell.clear();      // all of it, also names the page does not handle (.env, "a b.txt")
    files = new Map(); known.clear(); dirty.clear(); odd.clear();
    missing = false;
    await stored(store.clear());
    await Promise.all(list.map((f) => keep(f.path, f.text)));
    st.open = list.map((f) => f.path); st.cur = st.open[0];
    marks = new Map(); lastScript = ""; problem = ""; note = "";
    listing = list.map((f) => ({ path: f.path, dir: false })); grey = new Map();
    renderTabs(); loadEditor(); saveState(); draw();
    if (!shell || !linked) return;      // boot's restore brings them
    await restore(list);
    check();
  });
}

// ---------- file tabs ----------
function renderTabs() {
  $("tabs").innerHTML = st.open.map((p, i) =>
    `<div class="tab${p === st.cur ? " on" : ""}" role="tab" aria-selected="${p === st.cur}" tabindex="0" data-i="${i}" title="Double-click to rename">` +
    `<span class="nm">${esc(p)}</span>` +
    `<button class="tx" data-close="${i}" aria-label="Delete ${esc(p)}" title="Delete this file">×</button></div>`).join("");
  const name = target();
  $("run").title = name ? `Save the files into the Linux and type "bash ${name}" into the terminal` : "No script to run: a script's name ends in .sh";
}
function openPath(p) {
  if (grey.get(p)) return say(notKept(p, grey.get(p)));
  if (typeof files.get(p) !== "string") return;
  if (!st.open.includes(p)) st.open.push(p);
  if (p === st.cur) return renderTabs();
  st.cur = p;
  renderTabs(); loadEditor(); saveState(); draw(); check();
}
/** -> whether a tab was open for the path */
function closeTab(p) {
  const i = st.open.indexOf(p);
  if (i < 0) return false;
  st.open.splice(i, 1);
  marks.delete(p);
  if (st.cur === p) { st.cur = st.open[Math.min(i, st.open.length - 1)] || ""; loadEditor(); check(); }
  renderTabs(); saveState(); draw();
  return true;
}
/** A file made in the page (+, Open files): open, and written with the next flush. */
function create(p, t) {
  files.set(p, t); dirty.add(p);
  if (!st.open.includes(p)) st.open.push(p);
  st.cur = p;
  renderTabs(); loadEditor(); saveState(); draw(); later();
}
async function move(from, to) {
  if (shell && linked) {
    await ensureFolder();
    if (dirty.has(from)) await writeOut(from);      // a new file is not in the Linux yet
    await shell.rename(from, to);
  }
  const t = files.get(from);
  drop(from); keep(to, t);
  if (known.has(from)) { known.set(to, known.get(from)); known.delete(from); }      // mv keeps size and mtime
  if (dirty.delete(from)) dirty.add(to);
  st.open = st.open.map((p) => (p === from ? to : p));
  if (st.cur === from) st.cur = to;
  marks.delete(from); problem = "";
  saveState(); draw(); settle(); check();
}
function rename(i) {
  const tab = $("tabs").querySelector(`.tab[data-i="${i}"] .nm`), old = st.open[i];
  if (!tab) return;
  tab.outerHTML = `<input class="rn" value="${esc(old)}" aria-label="File name" spellcheck="false">`;
  const inp = $("tabs").querySelector(".rn");
  let done = false;
  const finish = (yes) => {
    if (done) return;
    done = true;
    const name = inp.value.trim();
    if (yes && name && name !== old) {
      if (!okPath(name)) setState("A file name has letters, digits, dots, - and _ and no spaces: backup.sh, names.txt", "err");
      else if (files.has(name) || listing.some((e) => e.path === name)) setState(`There already is a file called ${name}`, "err");
      else return serial(() => move(old, name)).then(() => { renderTabs(); renderGutter(); });
    }
    renderTabs(); renderGutter();
  };
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") finish(true); else if (e.key === "Escape") finish(false); e.stopPropagation(); });
  inp.addEventListener("blur", () => finish(true));
  inp.focus(); inp.select();
}
$("tabs").addEventListener("click", async (e) => {
  const close = e.target.closest("[data-close]"), tab = e.target.closest(".tab[data-i]");
  if (e.target.closest(".rn")) return;
  if (close) {      // until the tree has its own delete (Task 5), the × deletes the file
    const p = st.open[+close.dataset.close];
    if (!(await ask(`Delete ${p}? Its text is gone for good.`, "Delete file"))) return;
    serial(async () => {
      if (shell && linked) { await ensureFolder(); await shell.remove(p); }
      known.delete(p); dirty.delete(p); odd.delete(p);
      drop(p); closeTab(p);
      listing = listing.filter((x) => x.path !== p); draw();
    });
  } else if (tab) openPath(st.open[+tab.dataset.i]);
});
// the + sits next to the tab list, not in it: a list of tabs holds tabs only (screen readers count them)
$("add").addEventListener("click", () => {
  let n = 2;
  while (files.has(`script${n}.sh`) || listing.some((e) => e.path === `script${n}.sh`)) n++;
  create(`script${n}.sh`, "#!/bin/bash\n\n");
  rename(st.open.length - 1);
});
$("tabs").addEventListener("dblclick", (e) => { const tab = e.target.closest(".tab[data-i]"); if (tab && !e.target.closest(".tx")) rename(+tab.dataset.i); });
$("tabs").addEventListener("keydown", (e) => {
  const tab = e.target.closest(".tab[data-i]");
  if (!tab || e.target !== tab) return;
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPath(st.open[+tab.dataset.i]); }
  else if (e.key === "F2") { e.preventDefault(); rename(+tab.dataset.i); }
});
$("new-btn").addEventListener("click", async () => {
  if (await ask("Start an empty project? Everything in ~/project is replaced.", "Start empty project")) replaceProject([{ path: "script.sh", text: HELLO }]);
});
$("examples").innerHTML = '<option value="">Examples…</option>' + EXAMPLES.map((x) => `<option value="${x.id}">${esc(x.title)}</option>`).join("");
$("examples").addEventListener("change", async (e) => {
  const x = EXAMPLES.find((y) => y.id === e.target.value);
  e.target.value = "";
  if (x && (await ask(`Load the example "${x.title}"? Everything in ~/project is replaced.`, "Load example"))) replaceProject(asFiles(x));
});
$("open-btn").addEventListener("click", () => $("open-in").click());
$("open-in").addEventListener("change", async (e) => {
  for (const f of e.target.files) {
    if (f.size > 1 << 20) { setState(`${f.name} is larger than 1 MB: the tabs are for scripts and small text files`, "err"); continue; }
    const name = f.name.replace(/[^\w.-]/g, "_").replace(/^[^A-Za-z0-9_]/, "_").slice(0, 64);       // a name the tab bar and the Linux both take
    create(name, (await f.text()).replace(/\r\n?/g, "\n"));
  }
  e.target.value = "";
});
$("save-btn").addEventListener("click", () => {
  if (!st.cur) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text()], { type: "text/plain" }));
  a.download = st.cur.split("/").pop();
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
  const ta = $("src");
  ta.value = text(); ta.readOnly = !st.cur;      // no tab open: nothing to type into
  lines = countLines(ta.value);
  if (isScript(st.cur)) lastScript = st.cur;
  paint();
  $("ed").scrollTop = 0; $("ed").scrollLeft = 0;
}
// the open file changed in the terminal: the new text, the caret where it was
function showText() {
  const ta = $("src"), a = ta.selectionStart, b = ta.selectionEnd;
  ta.value = text(); ta.setSelectionRange(a, b);
  lines = countLines(ta.value);
  paint();
}
function paint() {
  $("hl").innerHTML = highlight(text()) + "\n";
  renderGutter();
}
function renderGutter() {
  const mk = marks.get(st.cur);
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
// the text is the tab's at once; 250 ms after the last key it goes into the Linux and the store
$("src").addEventListener("input", () => {
  const ta = $("src"), p = st.cur;
  if (!p || ta.value === text()) return;
  files.set(p, ta.value); dirty.add(p); lines = countLines(ta.value);
  marks.delete(p);    // bash's messages no longer match this text
  note = "";          // the visitor has moved on from what the last look said
  paint(); followCaret(); later();
});
document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });      // the tab may be going away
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
  if (isScript(st.cur)) return st.cur;
  const isFile = (p) => typeof files.get(p) === "string";
  return isFile(lastScript) ? lastScript : [...files.keys()].find((p) => isFile(p) && isScript(p)) || "";
}
async function run() {
  if (!shell || !pty) return setState("The Linux is not up: wait for the green dot, or reload the page if it ended", "wait");
  const name = target();
  if (!name) return setState("No script to run: give a file a name that ends in .sh", "err");
  try {
    await flush();
    const stuck = dirty.has(name) ? name : [...dirty][0];      // Run never runs an older text than the tab's
    if (stuck) return say(`Could not write ${stuck} into the Linux: not run`, "err");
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
    await loaded;
    // the Linux gets the project, then the terminal opens in it, then the first look
    await serial(async () => {
      const sent = new Map(files);
      try {
        await restore([...sent].map(([path, t]) => ({ path, text: t })));
        for (const p of dirty) if (files.get(p) === sent.get(p)) dirty.delete(p);      // typed before the Linux was up: it has it now
      } finally { linked = true; }
    });
    await startTerminal();
    chip(said.stdout.trim() || "Linux", "ok");
    settle();
    serial(look).then(check);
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
  split.addEventListener("pointerup", () => { split.removeEventListener("pointermove", move); saveState(); }, { once: true });
});
$("split").addEventListener("keydown", (e) => {
  const d = e.key === "ArrowUp" ? 24 : e.key === "ArrowDown" ? -24 : 0;
  if (d) { e.preventDefault(); setBottom(document.querySelector(".bottom").offsetHeight + d); saveState(); }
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
sayBottom();
const loaded = loadProject().then(() => { if (st.bottom) setBottom(st.bottom); renderTabs(); loadEditor(); draw(); });
// for tests/browser.mjs. hold(true): typed text is not written until hold(false), so a test can change a file on both sides
window.T = {
  screen, get term() { return term; }, get ready() { return !!pty; },
  tree: () => [...$("files").querySelectorAll("[data-path]")].map((el) => ({ path: el.dataset.path, dir: el.classList.contains("dir"), grey: el.dataset.grey || "" })),
  hold(on) { holding = on; if (!on) flush(); },
};
boot();
