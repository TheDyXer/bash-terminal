// The page: the file tree of ~/project, an editor for its files, the Run key, and a terminal on the Linux in this tab.
// What is asked of the Linux is in shell.js, the rules of the folder in project.js; this file is the DOM around them.
import { EXAMPLES } from "./examples.js";
import { Shell, isScript } from "./shell.js";
import { kept, compare, isText, fromV1, intoFromV1, okPath, MAX_FILE } from "./project.js";
import { openStore } from "./store.js";
import { createTree, whyNot, shown, SLASH_RULE } from "./tree.js";
import { XTERM, XTERM_FIT, IMAGES } from "./build.js";
import { DISTROS, ABOUT, idOf, pick, chipText, memoryNote, startText } from "./distros.js";
import { createDebug } from "./debug-page.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const STATE = "bash.v2", V1 = "bash.v1";
const LOOK = 2000;               // ms between two looks at ~/project
const HELLO = '#!/bin/bash\n\necho "Hello!"\n';
const READY = "Ready. Press Run (F9), or type in the terminal";
const MISSING = "~/project is missing in the terminal: your files here were kept";
const PUT_BACK = "~/project was missing in the terminal: your files were put back";
const UNREADABLE = "~/project cannot be read in the terminal: your files here were kept";
const PUT_BACK_FAILED = "Could not put your files back into ~/project:";
const FROM_V1 = "Text from a tab of the old version is in the folder from-v1";
const FROM_V1_LEFT = "Some text from a tab of the old version did not fit here and was left where it was";
const clashed = (path) => `${path} changed in the terminal while you typed: your text was kept`;
const WHY = { size: "larger than 1 MB", binary: "not a text file", name: "its name has characters the page does not handle", full: "the project is over 5 MB" };
const notKept = (path, why) => `${shown(path)} is not kept and cannot be opened here: use the terminal (${WHY[why]})`;
const asFiles = (x) => x.files.map((f) => ({ path: f.name, text: f.text }));      // examples.js names them as version 1 did
const countLines = (s) => { let n = 1; for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", i + 1)) n++; return n; };
const count = (name) => { try { window.umami?.track(name); } catch { /* a blocker, or offline: nothing is counted */ } };

// ---------- state ----------
// files: the browser's copy of ~/project (path -> text, or null for a folder), what the store holds.
// known: a file as the page last read or wrote it in the Linux ({ size, mtime, seen }); dirty: typed, not yet written there.
let keeps = true;      // false in a tab that did not get the lock: it leaves bash.v2 to the tab that keeps the project
let st = { open: [], cur: "", bottom: 0, closed: [] };      // kept as bash.v2; closed: the folders closed in the tree
let store = null, files = new Map();
const known = new Map(), dirty = new Set();
const odd = new Map();      // path -> "binary" | "size": kept by its listed size, but its bytes said otherwise
const made = new Set();     // folders made in the page whose mkdir has not run yet: a look in between does not drop them
let listing = [], grey = new Map();      // what the last look saw: the tree shows it
const greyDirs = new Set();      // grey folders seen in this tab: each is closed once, when first seen
let linked = false;      // the Linux has the project (restore is done)
let folder = "";         // ~/project's id as last listed: another id means it was made again
let missing = false, unreadable = false, holding = false, warned = false;
let shell = null, pty = null, term = null;      // the Linux side, once it runs
let marks = new Map();                           // path -> Map(line -> what bash -n said)
let lines = 1, charW = 8, LINE = 23, lastScript = "";      // charW, LINE: an editor cell in px, measured (the look sets the font and --lh)
const text = () => (typeof files.get(st.cur) === "string" ? files.get(st.cur) : "");
const tree = createTree($("files"), { open: openPath, create: newItem, rename: renamePath, remove: removePath, fold, say: refuse });
const under = (p, root) => p === root || p.startsWith(root + "/");      // the path is root or inside it
const moved = (p, from, to) => (under(p, from) ? to + p.slice(from.length) : p);
// the debugger (debug-page.js): what it needs of the page
const debug = createDebug({ pty: () => pty, run, say: sayDbg, open: openPath, current: () => st.cur, text: (p) => files.get(p), state: () => st, save: saveState });

function saveState() { if (!keeps) return; try { localStorage.setItem(STATE, JSON.stringify(st)); } catch { /* storage full or off: the tabs stay as they are */ } }
// the line is cut to the band's width: the whole text is its title too
function setState(text, kind) { if ($("state").textContent !== text) $("state").textContent = $("state").title = text; $("state").dataset.kind = kind || "idle"; }
function chip(text, kind) { $("engine").textContent = text; $("engine").dataset.kind = kind; }
// One bar for every notice: one that comes while another is shown goes on a line of its own after it, so none hides
// another (the other tab's least of all); closed, the next one starts it anew. The reload key stays while a notice
// that wants it is there. linux: the notice is about the Linux that runs or ran, and goes once another one has started.
const aboutLinux = new Set();
function notice(text, reload, linux) {
  const now = $("notice").hidden ? "" : $("notice-text").textContent;
  if (linux) aboutLinux.add(text);
  if (now.split("\n").includes(text)) return;
  $("notice-text").textContent = now ? now + "\n" + text : text;
  if (reload || !now) $("notice-do").hidden = !reload;
  $("notice").hidden = false;
}
// another Linux has started: what was said about the one before is no longer true. The others stay; every notice
// that wants a reload is about a Linux, so the reload key goes
function forgetLinux() {
  const rest = $("notice").hidden ? [] : $("notice-text").textContent.split("\n").filter((l) => !aboutLinux.has(l));
  aboutLinux.clear();
  $("notice-text").textContent = rest.join("\n");
  $("notice").hidden = !rest.length;
  $("notice-do").hidden = true;
}
function fail(e) { setState(shown(e && e.message || e), "err"); }
// what bash -n says about the open script; what a look or a failed write had to say (stays until the visitor types); whether the "terminal is busy" message is up
let problem = "", note = "", noteKind = "wait", busy = false;
function settle() { busy = false; if (note) setState(note, noteKind); else if (problem) setState(problem, "err"); else setState(READY); }
function say(text, kind = "wait") { covers = null; note = text; noteKind = kind; settle(); }
// The debugger's own lines (starting, debugging, its refusals) cover a kept note instead of ending it: "" brings it back
let covers = null;      // [text, kind] of the note under the debugger's line
function sayDbg(text, kind = "wait") {
  if (text) { covers ??= [note, noteKind]; note = text; noteKind = kind; } else { [note, noteKind] = covers || ["", "wait"]; covers = null; }
  settle();
}
// The question opens on Cancel (autofocus). Its close event comes a task after the closing: a question asked right
// after the last one closed would otherwise take that event as its own answer.
let answer = null;      // the resolve of the question last asked, until its answer is known
function ask(text, yes) {
  const d = $("ask");
  answer?.(d.returnValue === "yes");      // closed, its close event not here yet: the dialog still holds its answer
  $("ask-text").textContent = text; $("ask-yes").textContent = yes;
  d.returnValue = "";
  d.showModal();
  return new Promise((ok) => { answer = ok; });
}
$("ask").addEventListener("close", () => {
  if ($("ask").open || !answer) return;      // the late close event of a question already answered
  const ok = answer; answer = null;
  ok($("ask").returnValue === "yes");
});
function draw() { tree.render(listing, { current: st.cur, grey, closed: st.closed }); }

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
  store.onfall = () => stored(Promise.resolve());      // the browser took the database away: said at once
  // a record of another shape (another build's) is skipped and stays in the database; a record with a text is taken as text
  for (const [p, v] of await store.all()) {
    const t = v === null || typeof v === "string" ? v : typeof v?.text === "string" ? v.text : undefined;
    if (okPath(p) && t !== undefined) files.set(p, t);
  }
  if (!(await firstTab())) {
    store.close();      // its connection would only stand in the way of a newer page
    store = await openStore({ open() { throw new Error("another tab keeps the project"); } });      // memory only
    for (const [p, t] of files) store.put(p, t);
    warned = true; keeps = false;
    notice("This project is open in another tab, so what you change here is not kept. To work here, close the other tab, then reload this one.");
  }
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STATE)); } catch { /* nothing kept, or storage is switched off */ }
  let old = null, left = false;      // left: some of version 1's text found no place here, so bash.v1 stays
  try { old = fromV1(JSON.parse(localStorage.getItem(V1))); } catch { /* not there or not readable: it stays as it is */ }
  if (!files.size) {
    const start = old || { files: asFiles(EXAMPLES[0]), cur: EXAMPLES[0].files[0].name };
    await Promise.all(start.files.map((f) => keep(f.path, f.text)));
    saved = { open: start.files.map((f) => f.path), cur: start.cur, bottom: saved?.bottom };
  } else if (old && keeps) {
    // a tab of version 1 left open went on writing its copy: what differs goes into from-v1/, next to the project
    const into = intoFromV1(old.files, files);
    await Promise.all(into.put.map((f) => keep(f.path, f.text)));
    left = into.stays;
    if (into.put.length || left) say([into.put.length && FROM_V1, left && FROM_V1_LEFT].filter(Boolean).join(". "));
  }
  // version 1's copy goes only when the new store holds all its files for good (a tab that keeps nothing leaves it)
  if (old && keeps && store.lasting && !left) try { localStorage.removeItem(V1); } catch { /* it stays; read again next time */ }
  const open = Array.isArray(saved?.open) ? [...new Set(saved.open)].filter((p) => typeof files.get(p) === "string") : [];
  if (!open.length) { const first = [...files.keys()].find((p) => typeof files.get(p) === "string"); if (first) open.push(first); }
  const closed = Array.isArray(saved?.closed) ? saved.closed.filter((p) => typeof p === "string") : [];
  st = { open, cur: open.includes(saved?.cur) ? saved.cur : open[0] || "", bottom: +saved?.bottom || 0, closed, bps: saved?.bps };      // bps: debug-page.js checks it
  if (store.lasting) saveState();      // a reload opens the same tabs even when no tab was touched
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
    debug.prune();      // a breakpoint past the end of the text just written goes
    if (note.startsWith(failed)) say("");
  } catch (e) { say(`${failed} ${shown(e && e.message || e)}`, "err"); }
}
/** The Linux gets the files. known then holds the ones written as they are there, before the terminal can change
 *  them: a file typed in from now on, and changed in the terminal too, is a clash; one only typed in is not.
 *  onlyNew: what is there by then stays (shell.restore); a file left alone keeps the known it had, so the next look
 *  reads it like any file the terminal changed (or calls it a clash when typed in). -> { found: the listing after, wrote } */
async function restore(list, onlyNew = false) {
  const done = await shell.restore(list, onlyNew), found = await shell.list();
  // what each write left, not what the list saw: the terminal may change a file in between, and that is a change
  for (const w of done) known.set(w.path, { size: w.size, mtime: w.mtime, seen: w.mtime });
  folder = found.id;
  return { found, wrote: new Set(done.map((w) => w.path)) };
}
/** ~/project went missing in the terminal (removed, moved away, made again): that never means "these files were
 *  deleted". What the page has and the folder lacks goes back, with the page's text; what is listed is left to the
 *  compare with the known it had, so a file changed in a moved folder is read, not overwritten. -> the listing after */
async function putBack(found) {
  const listed = new Set(found.entries.map((e) => e.path));
  const back = [...files].filter(([p]) => !listed.has(p)).map(([path, t]) => ({ path, text: t }));
  const { found: after, wrote } = await restore(back, true);      // the terminal may be filling the folder right now: nothing there is overwritten
  missing = false;
  if (wrote.size) say(PUT_BACK); else if (note === MISSING || note.startsWith(PUT_BACK_FAILED)) say("");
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
  const lost = () => { if (!missing) { missing = true; say(MISSING); } };
  try {
    found = await shell.list();
  } catch (e) {      // nothing here changes: a folder that cannot be listed never means "these files were deleted"
    if (e && e.missing) lost();
    else { unreadable = true; if (!note) say(UNREADABLE); }      // said again while it holds; another note is never covered
    return;
  }
  if (missing || found.id !== folder) {
    try { found = await putBack(found); } catch (e) {      // tried again at the next look: folder and missing are as they were
      if (e && e.missing) lost(); else say(`${PUT_BACK_FAILED} ${shown(e && e.message || e)}`, "err");
      return;
    }
  }
  if (unreadable) { unreadable = false; if (note === UNREADABLE) say(""); }
  const have = new Set([...files].filter(([, t]) => typeof t === "string").map(([p]) => p));
  const why = kept(found.entries, have, new Set([...odd].filter(([, w]) => w === "binary").map(([p]) => p))), at = new Map(found.entries.map((e) => [e.path, e]));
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
  for (const [p, t] of files) if (t === null && !dirs.has(p) && !made.has(p)) drop(p);
  for (const p of dirs) if (!files.has(p)) keep(p, null);
  // made in the page and not in the Linux yet (a folder before its mkdir, a file before its first write): still in the tree
  listing = [...found.entries, ...[...made].filter((p) => !at.has(p)).map((path) => ({ path, dir: true })),
    ...[...dirty].filter((p) => !at.has(p) && !known.has(p) && typeof files.get(p) === "string").map((path) => ({ path, dir: false }))];
  grey = new Map([...why].filter(([, w]) => w));
  for (const [p, w] of odd) grey.set(p, w);
  debug.prune();      // the breakpoints of files gone from the folder go, and of lines a file no longer has
  // a grey folder (.git, node_modules) starts closed: its rows would fill the panel; a click opens it as any folder
  let shut = false;
  for (const e of found.entries) if (e.dir && grey.has(e.path) && !greyDirs.has(e.path)) { greyDirs.add(e.path); if (!st.closed.includes(e.path)) { st.closed.push(e.path); shut = true; } }
  if (shut) saveState();
  draw();
  looks++;
  if (changed) check();
}
let looking = false, looks = 0;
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
    files = new Map(); known.clear(); dirty.clear(); odd.clear(); made.clear();
    missing = false;
    await stored(store.clear());
    await Promise.all(list.map((f) => keep(f.path, f.text)));
    st.open = list.map((f) => f.path); st.cur = st.open[0]; st.closed = [];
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
  const had = $("tabs").contains(document.activeElement);      // the keyboard was on a tab, its × or its name: it stays on the open tab
  $("tabs").innerHTML = st.open.map((p, i) =>
    `<div class="tab${p === st.cur ? " on" : ""}" role="tab" aria-selected="${p === st.cur}" tabindex="0" data-i="${i}" title="Double-click to rename">` +
    `<span class="nm">${esc(p)}</span>` +
    `<button class="tx" data-close="${i}" aria-label="Close ${esc(p)}" title="Close this tab (the file stays)">×</button></div>`).join("");
  if (had) ($("tabs").querySelector(".tab.on") || $("add")).focus();
  const name = target();
  $("run").title = name ? `Save the files into the Linux and type "bash ${name}" into the terminal (F9)` : "No script to run: a script's name ends in .sh";
}
function openPath(p) {
  if (grey.get(p)) return say(notKept(p, grey.get(p)));
  if (typeof files.get(p) !== "string") return;
  if ($("files").classList.contains("open")) drawer(false);      // a phone: the file was chosen in the drawer
  if (!st.open.includes(p)) st.open.push(p);
  unfold(p);
  if (p !== st.cur) { st.cur = p; loadEditor(); check(); }
  renderTabs(); saveState(); draw();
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
// a file that is opened shows in the tree: the folders it is in open
function unfold(p) { st.closed = st.closed.filter((c) => !p.startsWith(c + "/")); }
function fold(p, shut) { st.closed = st.closed.filter((c) => c !== p); if (shut) st.closed.push(p); saveState(); draw(); }
// what the tree or a tab refused, or a rename or delete the Linux refused: it stays until the visitor types, or until one works
let treeNote = "";
function refuse(text) { say(treeNote = text, "err"); return false; }
/** A file made in the page (+, New file, Open files): open, and written with the next flush. */
function create(p, t) {
  files.set(p, t); dirty.add(p);
  if (!listing.some((e) => e.path === p)) listing = [...listing, { path: p, dir: false }];
  if (!st.open.includes(p)) st.open.push(p);
  st.cur = p; unfold(p);
  renderTabs(); loadEditor(); saveState(); draw(); later();
}
/** New file / New folder of the tree: scriptN.sh or folderN in dir ("" = the top). -> its path, or "" */
function newItem(dir, kind) {
  const at = (n) => (dir ? dir + "/" : "") + (kind === "dir" ? `folder${n}` : `script${n}.sh`);
  let n = kind === "dir" ? 1 : 2;
  while (files.has(at(n)) || listing.some((e) => e.path === at(n))) n++;
  const p = at(n);
  if (!okPath(p)) { refuse(`Nothing can be made in ${shown(dir)} here: use the terminal`); return ""; }
  if (kind === "file") { create(p, "#!/bin/bash\n\n"); return p; }
  made.add(p); keep(p, null);
  listing = [...listing, { path: p, dir: true }];
  unfold(p); saveState(); draw();
  serial(async () => {
    try { if (shell && linked) { await ensureFolder(); await shell.mkdir(p); } }
    catch (e) {
      if (files.get(p) === null) drop(p);
      listing = listing.filter((x) => x.path !== p); draw();
      refuse(`Could not make the folder ${p}: ${shown(e && e.message || e)}`);
    } finally { made.delete(p); }
  });
  return p;
}
/** The one rename, from a tab or from the tree: a file, or a folder with all that is in it. -> Promise<whether it was renamed>
 *  The names are checked in the chain, against the listing of the last look before it. */
function renamePath(from, to) {
  return serial(async () => {
    if (to === from) return false;
    if (to.slice(0, to.lastIndexOf("/") + 1) !== from.slice(0, from.lastIndexOf("/") + 1)) return refuse(SLASH_RULE);      // a rename never moves it to another folder
    const bad = whyNot(to) || [...files.keys()].filter((p) => under(p, from)).map((p) => whyNot(moved(p, from, to))).find(Boolean);
    if (bad) return refuse(bad);
    if (files.has(to) || listing.some((e) => e.path === to)) return refuse(`There already is a file called ${to}`);
    try { await move(from, to); } catch (e) { return refuse(`Could not rename ${from}: ${shown(e && e.message || e)}`); }
    if (note === treeNote) say("");
    return true;
  });
}
/** In the chain. The Linux first: when it refuses, the page is as it was. */
async function move(from, to) {
  if (shell && linked) {
    await ensureFolder();
    for (const p of [...dirty]) if (under(p, from)) await writeOut(p);      // the rename carries the newest text; a new file is not in the Linux yet
    await shell.rename(from, to);
  }
  // from here on nothing waits: the store, known, dirty, the tabs and the tree all move in one step
  for (const [p, t] of [...files]) if (under(p, from)) { keep(moved(p, from, to), t); drop(p); }      // a tab that dies in between has it twice, never not at all
  for (const m of [known, odd]) for (const [p, v] of [...m]) if (under(p, from)) { m.delete(p); m.set(moved(p, from, to), v); }      // mv keeps size and mtime
  for (const p of [...dirty]) if (under(p, from)) { dirty.delete(p); dirty.add(moved(p, from, to)); }
  listing = listing.map((e) => ({ ...e, path: moved(e.path, from, to) }));
  grey = new Map([...grey].map(([p, w]) => [moved(p, from, to), w]));
  st.open = st.open.map((p) => moved(p, from, to)); st.cur = moved(st.cur, from, to); st.closed = st.closed.map((p) => moved(p, from, to));
  lastScript = moved(lastScript, from, to);
  debug.follow(from, to);
  marks = new Map(); problem = "";
  saveState(); renderTabs(); draw(); settle(); check();
}
/** Delete, from the tree: a file, or a folder with all that is in it (grey files too). Asked first. -> Promise<whether it was deleted> */
async function removePath(p) {
  const isDir = files.get(p) === null || listing.some((e) => e.path === p && e.dir);
  if (!(await ask(isDir ? `Delete the folder ${p} and everything in it?` : `Delete ${p}? Its text is gone for good.`, isDir ? "Delete folder" : "Delete file"))) return false;
  return serial(async () => {
    try { if (shell && linked) { await ensureFolder(); await shell.remove(p); } } catch (e) { return refuse(`Could not delete ${p}: ${shown(e && e.message || e)}`); }
    // Gone in the Linux; now from the page, in this one step of the chain: no look sees the page still holding what the
    // folder lacks (that would be put back), and typed text that is not written yet goes with it (no late write brings it back).
    for (const q of [...files.keys()]) if (under(q, p)) drop(q);
    for (const set of [known, odd, dirty, made]) for (const q of [...set.keys()]) if (under(q, p)) set.delete(q);
    for (const q of st.open.filter((q) => under(q, p))) closeTab(q);
    st.closed = st.closed.filter((q) => !under(q, p));
    debug.follow(p, null);
    listing = listing.filter((e) => !under(e.path, p));
    grey = new Map([...grey].filter(([q]) => !under(q, p)));
    if (note === treeNote) say("");
    saveState(); draw();
    return true;
  });
}
function rename(i) {
  const tab = $("tabs").querySelector(`.tab[data-i="${i}"] .nm`), old = st.open[i];
  if (!tab) return;
  const dir = old.slice(0, old.lastIndexOf("/") + 1);      // a name is asked, not a path: the file stays in its folder
  tab.outerHTML = `<input class="rn" value="${esc(old.slice(dir.length))}" aria-label="New name for ${esc(old)}" spellcheck="false">`;
  const inp = $("tabs").querySelector(".rn");
  let done = false;
  const finish = (yes) => {
    if (done) return;
    done = true;
    const name = inp.value.trim();
    // a name with a / is refused by renamePath, as from the tree
    if (yes && name && dir + name !== old) return renamePath(old, dir + name).then(() => { renderTabs(); renderGutter(); });
    renderTabs(); renderGutter();
  };
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") finish(true); else if (e.key === "Escape") finish(false); e.stopPropagation(); });
  inp.addEventListener("blur", () => { if (document.hasFocus()) finish(true); });      // the window lost focus: a half-typed name waits
  inp.focus(); inp.select();
}
$("tabs").addEventListener("click", (e) => {
  const close = e.target.closest("[data-close]"), tab = e.target.closest(".tab[data-i]");
  if (e.target.closest(".rn")) return;
  if (close) closeTab(st.open[+close.dataset.close]);      // only the tab: the file stays (Delete is in the tree)
  else if (tab) openPath(st.open[+tab.dataset.i]);
});
// the + sits next to the tab list, not in it: a list of tabs holds tabs only (screen readers count them)
$("add").addEventListener("click", () => {
  const p = newItem("", "file");
  if (p) rename(st.open.indexOf(p));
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
// a name of the project's folder is refused (a file there would break the put-back); a file of the project with other
// text is replaced only after one question for all of them
$("open-in").addEventListener("change", async (e) => {
  const got = [];
  for (const f of e.target.files) {
    if (f.size > 1 << 20) { setState(`${shown(f.name)} is larger than 1 MB: the tabs are for scripts and small text files`, "err"); continue; }
    const name = f.name.replace(/[^\w.-]/g, "_").replace(/^[^A-Za-z0-9_]/, "_").slice(0, 64);       // a name the tab bar and the Linux both take
    if (files.get(name) === null || listing.some((x) => x.path === name && x.dir)) { refuse(`There already is a folder called ${name}`); continue; }
    got.push([name, (await f.text()).replace(/\r\n?/g, "\n")]);
  }
  e.target.value = "";
  const other = got.filter(([n, t]) => (files.has(n) || listing.some((x) => x.path === n)) && files.get(n) !== t).map(([n]) => n);
  const yes = !other.length || (await ask(`Replace ${other.join(", ")}?`, "Replace"));
  for (const [n, t] of got) if (yes || !other.includes(n)) create(n, t);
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
  ta.value = text(); ta.readOnly = !st.cur || debug.on();      // no tab open, or a debug session: nothing to type into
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
  covers = null;
  if (note) { note = ""; settle(); }      // the visitor has moved on from what the last look said: the line says so at once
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
  if (e.target.readOnly) return;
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
async function run(dbg = false) {
  // Debug's "starting" (debug-page.js) is not kept: the note it covers is back, so a refusal below shows instead and is
  // followed by that note, as after Run; a typed command leaves "starting" on screen
  if (dbg && covers) { [note, noteKind] = covers; covers = null; }
  if (!shell || !pty) return setState("The Linux is not up: wait for the green dot, or reload the page if it ended", "wait");
  const name = target();
  if (!name) return setState("No script to run: give a file a name that ends in .sh", "err");
  try {
    await flush();
    const stuck = dirty.has(name) ? name : [...dirty][0];      // Run never runs an older text than the tab's
    if (stuck) return say(`Could not write ${stuck} into the Linux: not run`, "err");
    if ((await (dbg ? shell.debug(name) : shell.run(name))).busy) { busy = true; return setState("The terminal is busy. End its program (Stop or Ctrl+C), then press Run again", "err"); }
    if (dbg) busy = false; else settle();      // Debug: the status line still says the debugger is starting
    term.focus();      // what the script asks for is typed there
    count(dbg ? "Debug" : "Run");
    if (!dbg) debug.ran();
    return true;
  } catch (e) { fail(e); }
}
$("run").addEventListener("click", () => run());
$("stop").addEventListener("click", () => { pty?.write("\x03"); term?.focus(); if (busy) settle(); });
// not behind a dialog (Help, a question); F7 and F8: debug-page.js
document.addEventListener("keydown", (e) => { if (e.key === "F9") { e.preventDefault(); if (!e.repeat && !document.querySelector("dialog[open]")) run(); } });

// ---------- the terminal: xterm.js on a login shell of the Linux ----------
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// a colour of the tokens as #rrggbb, the form xterm reads (a token may be a color-mix() of others): resolved by the
// style of a probe, then drawn into one pixel
const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
function hex(name) {
  const probe = document.createElement("i");
  probe.style.color = `var(${name})`;
  document.body.append(probe);
  pixel.clearRect(0, 0, 1, 1); pixel.fillStyle = getComputedStyle(probe).color; pixel.fillRect(0, 0, 1, 1);
  probe.remove();
  return "#" + [...pixel.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((v) => v.toString(16).padStart(2, "0")).join("");
}
// The look's fonts are in: its style sheet (look.js links A's when A is chosen), then the faces of --mono. Never more than
// 3 s: a font that does not come leaves the fallback font, not a page without a terminal.
function fontsIn() {
  const sheet = $("fonts-a");
  const linked = !sheet || sheet.sheet ? Promise.resolve() : new Promise((ok) => { sheet.addEventListener("load", ok, { once: true }); sheet.addEventListener("error", ok, { once: true }); });
  const faces = linked.then(() => Promise.all(["400", css("--mono-bold")].map((w) => document.fonts.load(`${w} 13.5px ${css("--mono")}`))));
  return Promise.race([faces.catch(() => {}), new Promise((ok) => setTimeout(ok, 3000))]);
}
const termTheme = () => ({ background: hex("--term"), foreground: hex("--term-ink"), cursor: hex("--term-accent"), cursorAccent: hex("--term"), selectionBackground: "rgba(255, 255, 255, .25)" });
async function openShell() {
  const mine = pty = await shell.open(term.cols, term.rows);
  // xterm says when it has drawn a piece; only then the next one is read, so a flood slows the program and not the page
  mine.output.pipeTo(new WritableStream({ write: (bytes) => new Promise((ok) => term.write(bytes, ok)) })).catch(() => {});
  // in grey (bright black), not dim: xterm lifts grey to 4.5:1 and leaves dim text under it
  const again = () => { if (pty === mine) { pty = null; term.write("\r\n\x1b[90m[the shell ended; here is a new one]\x1b[0m\r\n"); openShell().catch(fail); } };
  mine.ended.then(again, again);
}
async function startTerminal() {
  const [{ Terminal }, { FitAddon }] = await Promise.all([import(XTERM), import(XTERM_FIT)]);
  // xterm measures its cells when it opens (and again when the look changes its font): the font first
  await fontsIn();
  term = new Terminal({ fontFamily: css("--mono"), fontWeight: "400", fontWeightBold: css("--mono-bold"), fontSize: document.documentElement.classList.contains("phone") ? 12.5 : 13.5, lineHeight: 1.15,
    cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches, scrollback: 5000, minimumContrastRatio: 4.5, theme: termTheme() });      // xterm raises a colour of a program to 4.5:1 on the background
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open($("term"));
  fit.fit();
  // F7, F8 and F9 belong to the page (Next line, Debug or Continue, Run). Ctrl+V pastes, and Ctrl+C copies when something is selected, as on Windows; else they are the terminal's.
  term.attachCustomKeyEventHandler((e) => !(/^F[789]$/.test(e.key) || (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === "v" || (e.key === "c" && term.hasSelection())))));
  await openShell();
  term.onData((d) => { pty?.write(d); if (busy) settle(); });      // the visitor is dealing with the program: the message has done its job
  term.onResize(({ cols, rows }) => pty?.resize(cols, rows));
  new ResizeObserver(() => { if ($("term").clientHeight > 20) fit.fit(); }).observe($("term"));
  // another look or distro: the colours at once; another look's font once it is there, then the cells are measured again
  new MutationObserver((changes) => {
    term.options.theme = termTheme();
    if (changes.some((c) => c.attributeName === "data-look")) fontsIn().then(() => { term.options.fontFamily = css("--mono"); term.options.fontWeightBold = css("--mono-bold"); fit.fit(); });
  }).observe(document.documentElement, { attributeFilter: ["data-look", "data-distro"] });
  // a font that came after fontsIn() gave up: xterm measures its cells only when an option changes, and ignores the same value
  document.fonts.addEventListener("loadingdone", () => { const f = css("--mono"); term.options.fontFamily = f + " "; term.options.fontFamily = f; fit.fit(); });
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

const startup = [0, 0];      // when the terminal was started, when it opened (ms): for the tests
const CHOSEN = "bash.distro", STARTED = "bash.started";      // the distro to start; the ids started in this browser before (a JSON list)
const LEFT = "Installed programs and grey files stay behind.";      // what a switch does not take along: said once the new Linux runs, until the visitor types
let running = "", lastGood = "";      // the id of the Linux that runs; of the last one that started (a failed start goes back to it)
let vm = null, life = null;      // its kernel; the start it came from (a Linux of an older start ends without a word)
let chosen = "", starting = "", picking = false;      // what the picker shows; the distro being started; a click being answered
const remembered = (key) => { try { return localStorage.getItem(key); } catch { return null; } };      // storage switched off: nothing remembered
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage switched off: kept for this visit only */ } };
// a tab that keeps nothing keeps no choice either: the first tab would start it at its next reload
const choose = (id) => { if (keeps) remember(CHOSEN, id); };
const startedIds = () => { try { return [JSON.parse(remembered(STARTED))].flat().filter((s) => typeof s === "string"); } catch { return []; } };
// the status line while a distro starts; one the build has no image for gets the plain line, and start() says why it did not start.
// "kept for next time" only where a service worker keeps the download
const startLine = (d) => startText(d, !startedIds().includes(d.id) && IMAGES[d.id]?.start > 0, IMAGES[d.id]?.start, !!navigator.serviceWorker?.controller);
// the Linux before a switch gets LIMIT ms for each answer: late(p) is p's answer, or `then` when none came in time
const LIMIT = 5000, LATE = {};
const late = (p, then = LATE) => Promise.race([p, new Promise((ok) => setTimeout(() => ok(then), LIMIT))]);

// ---------- the distro picker: five buttons in a wide band, one menu in a narrower one (style.css shows one of them) ----------
// what a switch leaves behind is said before it: on each button, and with the menu (index.html)
const STAYS = $("distro-about").textContent;
$("distros").insertAdjacentHTML("afterbegin", DISTROS.map((d) =>
  `<button data-d="${esc(d.id)}" aria-pressed="false" title="${esc(`${d.title || `${d.name}, ${d.pm}`}. ${STAYS}`)}"><i></i>${esc(d.name)} <small>${esc(d.pm)}</small></button>`).join(""));
// on a phone the menu shares its row with the keys: its options say the name only
const menuText = () => { const phone = document.documentElement.classList.contains("phone"); for (const [i, d] of DISTROS.entries()) $("distro").options[i].text = phone ? d.name : `${d.name} · ${d.pm}`; };
$("distro").innerHTML = DISTROS.map((d) => `<option value="${esc(d.id)}"></option>`).join("");
menuText();
/** Both controls show `chosen`; while a distro starts, all of them are off and the chosen one says it is busy. */
function showPicker() {
  for (const b of $("distros").querySelectorAll("button")) {
    b.setAttribute("aria-pressed", b.dataset.d === chosen);
    b.setAttribute("aria-busy", !!starting && b.dataset.d === chosen);
    b.disabled = !!starting;
  }
  const menu = $("distro");
  menu.value = chosen; menu.disabled = !!starting; menu.setAttribute("aria-busy", !!starting);
  $("debug").disabled = !!starting;      // its Linux is not there yet (debug-page.js leaves F8 alone meanwhile)
}
$("distros").addEventListener("click", (e) => { const b = e.target.closest("button[data-d]"); if (b) switchTo(b.dataset.d); });
// The menu: a change switches at once only when a press of a pointer on the menu came last (a mouse, or a touch,
// where a phone's own picker has no Enter). Every other change waits for Enter, and the status line says so: the
// closed menu's keys fire change at once, and the open list takes its highlighted option also on Escape or Tab,
// with no key the page can see. So a keyboard pick confirmed in the open list needs one more Enter on the menu.
// Escape or leaving the menu brings back the chosen one.
const WAITS = "Press Enter to start";
let pressed = false;      // a pointer pressed the menu, and no key came since (a blur keeps it: a phone's picker takes the focus)
let covered = null;       // [text, kind] of the note the wait line covers: back when the wait ends
const unwait = () => { if (note.startsWith(WAITS)) say(...(covered || [""])); covered = null; };
for (const type of ["pointerdown", "mousedown", "touchstart"]) $("distro").addEventListener(type, () => { pressed = true; }, { passive: true });
$("distro").addEventListener("keydown", (e) => {
  pressed = false;
  if (e.key === "Enter") { const id = e.target.value; unwait(); if (id !== chosen) { e.preventDefault(); switchTo(id); } }
  else if (e.key === "Escape") { unwait(); showPicker(); }
});
$("distro").addEventListener("change", (e) => {
  const atOnce = pressed;
  pressed = false;
  if (atOnce) { unwait(); return switchTo(e.target.value); }      // a keyboard wait ends first: the pick may start nothing
  if (e.target.value === chosen) return unwait();      // back on the one that runs: nothing to wait for
  if (!note.startsWith(WAITS)) covered = [note, noteKind];
  say(`${WAITS} ${DISTROS.find((d) => d.id === e.target.value).name}, or Escape to stay on ${DISTROS.find((d) => d.id === chosen).name}`);
});
$("distro").addEventListener("blur", (e) => { if (e.target.value !== chosen && !starting) { unwait(); showPicker(); } });

// a debug session is ended here, after the question and before its Linux goes, with the limit of every wait for the old
// Linux; one that ended and is only looked back at closes. false would stop the switch
async function beforeSwitch() { await debug.end(late); }
/** The one switch, from a button or the menu. A program in the terminal: asked first, and No changes nothing and
 *  calls nothing. Then typed text into the store, the old Linux stopped, the chosen one started with the project
 *  from the page's copy. */
async function switchTo(id) {
  const distro = DISTROS.find((d) => d.id === id);
  if (!distro || picking || starting || id === running) return showPicker();
  picking = true;
  try {
    // a Linux that does not say whether a program runs is asked about as if one did
    if (shell && (debug.on() || (await late(shell.busy().catch(() => false), true))) && !(await ask(`A program is running in the terminal. Start ${distro.name} anyway? The program is stopped.`, `Start ${distro.name}`))) return showPicker();
    if ((await beforeSwitch()) === false) return showPicker();
    const keys = $("distros").contains(document.activeElement);
    chosen = starting = id;
    choose(id);
    document.documentElement.dataset.distro = id;      // the colours change before the download
    showPicker();
    say(startLine(distro));      // before the waits for the old Linux below, which can take seconds
    // the store has every typed text now, not after the 250 ms; the terminal's own changes come in with one more look
    clearTimeout(flushTimer);
    await Promise.all([...dirty].filter((p) => typeof files.get(p) === "string").map((p) => keep(p, files.get(p))));
    // the look and the chain get LIMIT ms each: a Linux that does not answer is stopped without them (typed text is
    // in the editor and the store already)
    let stuck = shell && linked && (await late(serial(look))) === LATE;
    say(startLine(distro));      // again if that look had a note of its own (the same text changes nothing)
    // nothing of the page reaches the old Linux from here on; what the chain still does there ends before it stops
    linked = false; shell = pty = null;
    if (!stuck) stuck = (await late(serial(() => {}))) === LATE;
    if (stuck) { chain = Promise.resolve(); looking = false; }      // a step that waits on the old Linux never ends: the new one gets a chain of its own
    life = null; vm?.stop(); vm = null; running = "";
    term?.reset();
    await start(id, true);
    if (keys) ($("distro").offsetParent ? $("distro") : $("distros").querySelector('[aria-pressed="true"]'))?.focus();      // disabled, it had lost the keyboard
  } finally {
    picking = false;
    if (starting) { starting = ""; showPicker(); }      // ended before start() did, which clears it itself
  }
}

async function boot() {
  const { id, gone } = pick(remembered(CHOSEN)), distro = DISTROS.find((d) => d.id === id);
  if (gone) notice(`The distro you used last${gone === "it" ? "" : ` (${gone})`} is not offered here any more. This is ${distro.name}; your files are kept.`, false, true);
  chosen = starting = id;
  document.documentElement.dataset.distro = id;
  showPicker();
  if (!note) setState(startLine(distro), "wait");
  await keepDownloads();
  if (!note) setState(startLine(distro), "wait");      // the service worker may have taken over: now it is known whether the download is kept
  await start(id, false);
}
/** Starts the distro and gives it the project, then the terminal. switching: false at the page's start. A start that
 *  fails goes back to the last distro that ran: what the page shows, and what a reload starts. */
async function start(id, switching) {
  const distro = DISTROS.find((d) => d.id === id), me = life = {};
  chip("Starting…", "boot");
  try {
    const { startLinux } = await import("./vm.js");
    vm = await startLinux(id, (stage) => chip(stage, "boot"), (why) => {
      if (life !== me) return;
      shell = pty = null; running = "";      // its button starts it again
      chip("Linux ended", "off");
      notice(`The Linux in this tab ended (${shown(why)}). Your tabs are kept; reload the page to start a new one.`, true, true);
    });
    // what the Linux says about itself: the chip, the page's colours (theme.css), and whether dnf will have room
    const said = await vm.exec("bash", ["-c", ABOUT]);
    if (switching) forgetLinux();      // this one answers: what was said about the one before is past
    const [bash = "", mem = "", ...os] = said.stdout.split("\n");
    const engine = said.exitCode === 0 && /^\d/.test(bash) ? chipText(os.join("\n"), bash.trim()) : "";
    const kind = idOf(os.join("\n"));
    if (kind) document.documentElement.dataset.distro = kind;
    const low = memoryNote(id, +(/^MemTotal: *(\d+)/.exec(mem)?.[1]));
    if (low) notice(low, false, true);
    shell = new Shell(vm);
    debug.start(vm);      // its files and channel while the project goes in: a `debug` typed at the first prompt finds them
    await loaded;
    // the Linux gets the project, then the terminal opens in it, then the first look
    await serial(async () => {
      const sent = new Map(files);
      if (!note) setState("Putting your files back…", "wait");      // a big project takes seconds
      try {
        await restore([...sent].map(([path, t]) => ({ path, text: t })));
        // typed before the Linux was up: it has it now. The store too, before the mark goes: the flush still to come
        // stores only what is marked, so text typed in its last 250 ms would be in the editor and the Linux only
        for (const p of dirty) if (files.get(p) === sent.get(p)) { if (typeof sent.get(p) === "string") keep(p, sent.get(p)); dirty.delete(p); }
      } finally { linked = true; }
      if (dirty.size) later();      // typed while the files went in: written with the next flush
    });
    startup[0] = performance.now();
    if (term) await openShell(); else await startTerminal();
    startup[1] = performance.now();
    running = lastGood = id;
    // kept only where the service worker keeps the download too (not in a private window): the next start says so
    const started = startedIds();
    if (!started.includes(id) && navigator.serviceWorker?.controller) remember(STARTED, JSON.stringify([...started, id]));
    chip(engine || "Linux", "ok");
    if (switching) say(`${distro.name} runs now. ${LEFT}`); else settle();
    serial(look).then(check);
  } catch (e) {
    chip("Not running", "off");
    const why = shown(e && e.message || e);
    if (lastGood) {      // the Linux before is gone already: a reload brings the last one that ran back, with the files
      life = null; vm?.stop(); vm = null; linked = false; shell = pty = null;
      chosen = lastGood; choose(lastGood); document.documentElement.dataset.distro = lastGood;
      say("The editor works; the Linux does not run", "err");
      notice(`${distro.name} could not be started (${why}). Reload to go back to ${DISTROS.find((d) => d.id === lastGood).name}; your files are kept.`, true, true);
      return;
    }
    setState("The editor works; the Linux does not run", "err");
    notice(e && e.unsupported ? `This browser cannot run the Linux: ${why}.` : `The Linux did not start: ${why}.`, !(e && e.unsupported), true);
  } finally { starting = ""; showPicker(); }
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

// ---------- phones: the files are a drawer over the editor and the terminal (style.css). Files opens it; a file chosen,
// Escape, the keyboard or a touch going elsewhere, or the window leaving the phone's layout closes it. Open, the
// keyboard is in it; closed from inside, the keyboard is back on Files ----------
function drawer(open) {
  const had = $("files").contains(document.activeElement);
  $("files").classList.toggle("open", open);
  $("files-btn").setAttribute("aria-expanded", open);
  if (open) ($("files").querySelector('[role="treeitem"][tabindex="0"]') || $("new-file")).focus();
  else if (had && $("files-btn").offsetParent) $("files-btn").focus();      // no Files button (not a phone any more): the keyboard stays
}
$("files-btn").addEventListener("click", () => drawer(!$("files").classList.contains("open")));
$("files").addEventListener("keydown", (e) => { if (e.key === "Escape" && $("files").classList.contains("open")) drawer(false); });
document.addEventListener("pointerdown", (e) => { if ($("files").classList.contains("open") && !e.target.closest("#files, #files-btn, dialog")) drawer(false); });
// what the drawer covers is not for the keyboard while it is open (a question asked from a row is)
document.addEventListener("focusin", (e) => { if ($("files").classList.contains("open") && !e.target.closest("#files, dialog")) drawer(false); });

// ---------- help, messages ----------
// Help's install lines are the ones the go/no-go test runs: "Name, pm: <code>install</code>"
$("installs").append(...DISTROS.map((d) => {
  const li = document.createElement("li"), name = document.createElement("b"), code = document.createElement("code");
  name.textContent = d.name;
  // a word per span that does not wrap: a narrow window breaks between words, never inside "--noconfirm"
  code.append(...d.install.split(" ").flatMap((w, i) => { const s = document.createElement("span"); s.textContent = w; return i ? [" ", s] : [s]; }));
  li.append(name, `, ${d.pm}: `, code);
  return li;
}));
$("help-btn").addEventListener("click", () => $("help").showModal());
// Settings: a choice applies at the click; closed (Close, Escape), the keyboard is back on its button
$("settings-btn").addEventListener("click", () => {
  const now = $("settings").querySelector(`input[value="${document.documentElement.dataset.look}"]`);
  now.checked = true;
  $("settings").showModal();
  now.focus();      // not the first radio: an arrow key there would choose the other look
});
$("settings").addEventListener("change", (e) => { if (e.target.name === "look") window.setLook(e.target.value); });
$("settings").addEventListener("close", () => $("settings-btn").focus());
$("engine").addEventListener("click", () => $("help").showModal());
$("notice-x").addEventListener("click", () => { $("notice").hidden = true; });
$("notice-do").addEventListener("click", () => location.reload());

// ---------- start ----------
// the size of one character of the editor; again once the site's font is there, and when the look changes
function measure() {
  const probe = document.createElement("span");
  probe.textContent = "0".repeat(50);
  $("hl").append(probe);
  charW = probe.getBoundingClientRect().width / 50 || 8;
  probe.remove();
  LINE = parseFloat(getComputedStyle($("src")).lineHeight) || 23;
}
measure();
document.fonts.ready.then(measure);
// another look, or the window going in or out of the phone's layout (class phone, look.js): the editor's cell again; the drawer closed
new MutationObserver(() => { measure(); sayBottom(); menuText(); fontsIn().then(measure); if ($("files").classList.contains("open")) drawer(false); })
  .observe(document.documentElement, { attributeFilter: ["data-look", "class"] });
sayBottom();
const loaded = loadProject().then(() => { if (st.bottom) setBottom(st.bottom); renderTabs(); loadEditor(); draw(); });
// for tests/browser.mjs. hold(true): typed text is not written until hold(false), so a test can change a file on both sides
window.T = {
  screen, get term() { return term; }, get ready() { return !!pty; }, get distro() { return running; }, get looks() { return looks; }, get look() { return document.documentElement.dataset.look; }, get cell() { return [charW, LINE]; }, startup,
  tree: () => [...$("files").querySelectorAll("[data-path]")].map((el) => ({ path: el.dataset.path, dir: el.classList.contains("dir"), grey: el.dataset.grey || "" })),
  hold(on) { holding = on; if (!on) flush(); },
  dbg: () => debug.view(),
};
boot();
