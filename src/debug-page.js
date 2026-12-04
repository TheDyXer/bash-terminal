// The debug session in the page: the Debug button, the stops, the step buttons and keys, breakpoints in the gutter,
// look-back through the stops already taken, and Stop. The Linux side is debugger.js, the rules steps.js, the panel
// inspect.js. app.js hands this the parts of the page it needs and asks on() where the page must refuse something.
// A stop, its variables and its command come from the visitor's script: they reach the page through inspect.js
// (textContent, masked) only.
import { Debugger, START_MS } from "./debugger.js";
import { History, decide, reply, bpLine, toProject, inProject, bpsOf, followBps, pruneBps } from "./steps.js";
import { shown, callStack, HIDDEN } from "./dump.js";
import { createInspect, cell, where } from "./inspect.js";
import { shown as mask } from "./tree.js";

const $ = (id) => document.getElementById(id);
const countLines = (t) => t.split("\n").length;
const LOCKED = "Not while debugging: the files stay as they are until the script ends (Stop debugging)";
const STARTING = "Starting the debugger…";
const NO_START = "The debugger did not start: press Debug to try again";
// what rewrites the project or closes its tabs: refused while a session is on (the tree's rows and the tab's × are drawn anew)
const LOCK_IDS = ["new-btn", "open-btn", "examples", "add", "new-file", "new-dir"];
const LOCK_CLICK = "#new-btn, #open-btn, #examples, #add, #new-file, #new-dir, #tabs [data-close], #files [data-act]";
// not `disabled`: a button keeps the keyboard's focus, and a screen reader hears "unavailable" ("true", never "")
const disable = (el, yes) => (yes ? el.setAttribute("aria-disabled", "true") : el.removeAttribute("aria-disabled"));

/** app: { pty(), run(debug) -> Promise of true once the command is typed (after Run's flush), say(text, kind), open(path), current() -> path,
 *         text(path) -> string | undefined, state() -> bash.v2's object (bps is kept in it), save() }
 *  -> { start(vm), on() -> a session runs, view() -> what T.dbg() gives, follow(from, to | null), prune(), ran(), end(wait) -> Promise } */
export function createDebug(app) {
  let dbg = null, installed = false, begin, files = null, setting = null, auto = 0, again = false;
  let linux = new Promise((ok) => (begin = ok));      // the vm, once start(vm) has run: a Debug pressed before waits for it
  /** The two files into the Linux and the channel up. Shared while it runs; after a failure the next Debug tries again.
   *  A set-up for a Linux that another start replaced meanwhile installs nothing more and fails. */
  function setup() {
    const at = linux, gone = () => { if (at !== linux) throw new Error("another Linux started"); };
    const p = (setting ??= (async () => {
      const vm = await at;
      // the set-up's own limit: a download that never ends is given up, and the next Debug fetches again. The names
      // carry a hash, so the browser's cache serves them; only a try after one that failed or was given up skips it
      // (no-store), so that it does not wait behind the one still hanging
      files ??= await Promise.all(["debug-hook.sh", "debug-cmd.sh"].map((f) => fetch(new URL(f, import.meta.url), { signal: AbortSignal.timeout(START_MS), cache: again ? "no-store" : "default" })
        .then((r) => { if (!r.ok) throw new Error(f + ": " + r.status); return r.text(); })));
      gone();
      // the events of a Debugger whose Linux was replaced are nobody's
      const d = (dbg ??= new Debugger(vm, { hook: files[0], cmd: files[1] }, { start: (e) => d === dbg && onStart(e), stop: (x) => d === dbg && onStop(x), end: (e) => d === dbg && onEnd(e), lost: () => d === dbg && channelLost() }));
      await d.ensure();
      gone();
      installed = true; draw();
      if ($("state").textContent === NO_START) app.say("");      // a Debug given up before: it is set up now after all
    })().catch((e) => { again = true; throw e; }).finally(() => { if (setting === p) setting = null; }));
    return p;
  }
  setup().catch(() => {});      // at boot: said when Debug is pressed
  // the channel ended (killed, or the Linux ends it at once): put back by itself once per Debug. After that the next
  // Debug sets it up again; only a Debug that waits for it is told
  function channelLost() {
    if (!auto++) return void dbg.install().catch(() => {});      // said when Debug is pressed
    installed = false;
    if (starting) app.say(NO_START, "err");
  }
  let s = null;             // the session in the panel (running, or ended and still looked at)
  let said = "";            // the status line this put up, taken down at the end if it still stands
  const panel = createInspect($("dbg"), {
    all(yes) {
      if (!s) return;
      s.all = yes;
      if (s.cur) s.cur = fresh(s.cur.i) ?? s.cur;
      if (s.at !== null) s.back = fresh(s.at) ?? s.back;
      draw();
    },
  });

  // ---------- breakpoints: bash.v2's bps { path: [line] }, drawn on the gutter's .ln, sent with each reply ----------
  // (a line past a file's end goes when the file is saved, a file gone from ~/project when the tree sees it: prune)
  function bps() { const st = app.state(); return (st.bps = bpsOf(st.bps)); }
  /** the lines of a file that hold a breakpoint */
  function linesOf(path) {
    const list = bps();
    return new Set(typeof app.text(path) === "string" && Object.hasOwn(list, path) ? list[path] : []);
  }
  const all = () => new Map(Object.keys(bps()).map((p) => [p, linesOf(p)]).filter(([, l]) => l.size));
  function toggle(path, line) {
    const t = app.text(path);
    if (!path || typeof t !== "string") return;
    const have = linesOf(path), at = have.has(line) ? line : bpLine(t, line);
    if (at === null) return;
    const list = bps(), set = new Set(list[path]);
    if (have.has(at)) set.delete(at); else set.add(at);
    if (set.size) list[path] = [...set]; else delete list[path];
    app.save(); decorate();
  }
  // a click on a line number; F5 in the editor on the caret's line (the gutter takes no focus)
  $("lines").addEventListener("click", (e) => {
    const ln = e.target.closest(".ln");
    if (ln) toggle(app.current(), [...$("lines").children].indexOf(ln) + 1);
  });
  $("src").addEventListener("keydown", (e) => {
    if (e.key !== "F5" || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();      // not a reload
    const ta = e.target;
    toggle(app.current(), countLines(ta.value.slice(0, ta.selectionStart)));
  });
  /** the gutter as the page drew it, with the breakpoints and the line that runs next; #pc on that line */
  function decorate() {
    const path = app.current(), lines = $("lines").children, on = linesOf(path), v = s && viewed();
    const pc = v && (v.state === "stopped" || v.state === "back") && v.stop.path === path && v.stop.path ? v.stop.line : 0;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i], bp = on.has(i + 1), sr = ln.querySelector(".sr");
      ln.classList.toggle("bp", bp); ln.classList.toggle("pc", pc === i + 1);
      if (bp && !sr) ln.append(Object.assign(document.createElement("span"), { className: "sr", textContent: ", breakpoint" }));
      else if (!bp && sr) sr.remove();
      if (!ln.classList.contains("error")) ln.title = bp ? "Breakpoint: a click removes it" : "A click sets a breakpoint here";
    }
    $("pc").hidden = !pc || pc > lines.length;
    $("pc").style.setProperty("--at", Math.max(pc - 1, 0));
  }
  // app.js draws the gutter anew (another tab, new text): the marks again, before it is painted
  new MutationObserver(decorate).observe($("lines"), { childList: true });

  /** a file or folder renamed (to) or deleted (null): its breakpoints go with it */
  function follow(from, to) { followBps(bps(), from, to); app.save(); }

  // ---------- the session ----------
  const on = () => !!s && !s.over;
  const pass = (stop, text) => {      // a stop the visitor does not see, or the answer to the one shown
    try { dbg.resume(stop, text).catch(lost); } catch (e) { lost(e); }
  };
  function lost(e) { if (on()) app.say(`The debugger lost its line to the script (${mask(e?.message || e)}): press Stop debugging`, "err"); }

  function onStart(e) {
    if (on()) return;      // a debug inside the debugged script, a pipeline: its stops are sent on by decide
    begun();
    s = { sess: e.sess, cwd: e.cwd, path: e.path, script: e.script, history: new History(), intent: { sess: e.sess, mode: "s", from: null, bps: all() },
      queue: [], prev: null, shown: null, reading: null, base: null, cur: null, at: null, over: false, status: null, pressed: false, stopping: false, all: s?.all || false };
    $("src").readOnly = true;
    said = e.path !== null ? `Debugging ${mask(e.path)}. The editor is read-only until it ends`
      : `${mask(e.script)} ${inProject(e.script, e.cwd) === null ? "is outside ~/project" : "is in ~/project, but its name has characters the page does not handle"}: the debugger shows its stops, not its text`;
    app.say(said, "idle");
    lock(true); draw();
  }
  function onStop(stop) {
    if (!on() || stop.sess !== s.sess) return pass(stop, "x");
    if (s.shown || s.reading) s.queue.push(stop); else next(stop);
  }
  /** a stop's turn: sent on by decide, or read and shown. prev is the last stop seen, shown or sent on. */
  function next(stop) {
    const r = decide(stop, s.prev, s.intent);
    s.prev = stop;
    if (r !== null) pass(stop, r); else show(stop);
  }
  function drain() { while (on() && !s.shown && !s.reading && s.queue.length) next(s.queue.shift()); }
  // read while the stop is held: the hook empties the dump files once it is answered, so no reply before this ends
  async function show(stop) {
    const me = s;
    me.reading = stop;
    let got = { vars: new Map(), locals: null, cut: true };
    try {
      me.base ??= await dbg.base(me.sess).catch(() => null);
      got = await dbg.read(stop);
    } catch { /* unreadable: shown without its variables, and said */ }
    me.reading = null;
    if (s !== me || me.over) return pass(stop, "x");
    me.history.push(stop, got.vars, got.cut, got.locals);
    me.cur = fresh(me.history.dropped + me.history.length - 1);
    me.shown = stop; me.at = null;
    if (stop.path) {
      app.open(stop.path);
      if (app.current() === stop.path) reveal(stop.line);
    }
    draw();
  }
  /** stop i (dropped + index) as the panel shows it; history.at rebuilds from the oldest kept: once per event */
  function fresh(i) {
    const e = s.history.at(i - s.history.dropped);
    if (!e) return null;
    const locals = new Set(e.locals || []), first = i === 0;
    const rows = shown(e.vars, s.base, locals, s.all), have = new Set(rows.map((r) => r.name));
    // a change of flags alone has no row of shown(): it gets one. The first stop's "changes" are every name bash has
    for (const name of first ? [] : e.changed) {
      if (!have.has(name) && e.vars.has(name) && !HIDDEN.has(name) && !name.startsWith("__dbg")) rows.push({ name, ...e.vars.get(name), local: locals.has(name) });
    }
    rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const r of rows) r.changed = !first && e.changed.has(r.name);
    const args = e.vars.get("__dbg_a")?.value;
    return { i, stop: e.stop, rows, cut: e.cut, args: Array.isArray(args) ? args.map(([, v]) => v) : [], stack: callStack(e.vars, e.stop.line) };
  }
  const viewed = () => {
    const v = s.at !== null ? s.back : s.cur;
    const state = s.at !== null ? "back" : s.over ? "ended" : s.shown ? "stopped" : "running";
    return { state, ...(v || { stop: null, rows: [], cut: false, args: [], stack: [] }) };
  };

  // ---------- the buttons and keys ----------
  function step(mode) {
    if (!on() || !s.shown || s.stopping) return;      // no stop shown: nothing to answer (a double click sends one reply)
    const stop = s.shown, now = all();
    if (mode === "o" && stop.depth <= 1) return;
    if (mode === "c" && !now.size) mode = "x";      // nothing to stop at: the trap goes, the script runs at full speed
    s.intent = { sess: s.sess, mode, from: stop, bps: now };
    s.shown = null; s.at = null;
    pass(stop, mode === "x" ? "x" : reply(mode, now));
    try { draw(); } finally { drain(); }      // a stop waiting its turn is answered even when drawing fails
  }
  function move(d) {
    if (!s?.cur) return;
    const last = s.cur.i, first = s.history.dropped, i = (s.at ?? last) + d;
    if (i < first || i > last) return;
    if (i === last) { s.at = null; s.back = null; } else { s.at = i; s.back = fresh(i); }
    const st = s.back?.stop;
    if (st?.path) { app.open(st.path); if (app.current() === st.path) reveal(st.line); }
    draw();
  }
  async function stop() {
    if (!on()) return;      // pressed again while it works: the Debugger gives the same Stop
    const me = s;
    me.stopping = me.pressed = true;
    draw();
    try { await dbg.stop(app.pty(), me.sess); }
    catch (e) { if (s === me && !me.over) app.say(`Could not stop the script (${mask(e?.message || e)}): press Stop debugging again, or Ctrl+C in the terminal`, "err"); }
    finally { me.stopping = false; draw(); }
  }
  function onEnd(e) {
    if (!s || s.over || e.sess !== s.sess) return;      // the first end of the shown session counts
    s.over = true; s.status = s.pressed ? null : e.status; s.shown = null;
    $("src").readOnly = !app.current();
    if ($("state").textContent === said || $("state").textContent === LOCKED) app.say("");
    lock(false); draw();
    // the step keys are gone: the keyboard goes to Back, where looking back starts
    if (document.activeElement?.matches("#dbg-into, #dbg-next, #dbg-out, #dbg-cont")) $("dbg-back").focus();
  }
  function close() { s = null; draw(); }
  let starting = false, begun = () => {};      // begun: the session's start came
  async function debug() {
    if (on()) return stop();
    if (starting || $("debug").disabled) return;      // one start at a time: a second click or F8 does nothing; nor while a Linux starts
    if (!app.pty()) return app.run(true);      // it says the Linux is not up
    starting = true; auto = 0;
    app.say(STARTING);
    let timer;
    // "" once set up, else what the status line says. Too late: this Debug is dropped, a set-up that comes after types nothing
    const why = await Promise.race([setup().then(() => "", (e) => (e?.name === "TimeoutError" ? NO_START : `The debugger could not be set up in this Linux (${mask(e?.message || e)}): press Debug to try again`)),
      new Promise((ok) => { timer = setTimeout(ok, START_MS, NO_START); })]);
    clearTimeout(timer);
    try {
      if (why) return app.say(why, "err");
      const started = new Promise((ok) => (begun = () => ok(true)));
      // the ended session's look-back goes when the new one starts (onStart), not when refused. Typed, the start is
      // still on its way: a press until then would find the terminal busy, so it does nothing, and the status line
      // says it is starting (run() took that away; onStart puts its own). No start in time: it did not start
      if (await app.run(true)) {
        if (!on()) app.say(STARTING);
        if (!(await Promise.race([started, new Promise((ok) => { timer = setTimeout(ok, START_MS, false); })])) && $("state").textContent === STARTING) app.say(NO_START, "err");
      }
      clearTimeout(timer);
    } finally { starting = false; begun = () => {}; }
  }
  // after the end the key reads "Close debugger": it closes the panel and runs nothing (F8 starts a new Debug)
  $("debug").addEventListener("click", () => (s?.over ? close() : debug()));
  // aria-disabled: nothing to do now (no stop shown, no stop to go back to)
  for (const [id, fn] of [["dbg-into", () => step("s")], ["dbg-next", () => step("n")], ["dbg-out", () => step("o")], ["dbg-cont", () => step("c")], ["dbg-back", () => move(-1)], ["dbg-fwd", () => move(1)]]) {
    $(id).addEventListener("click", (e) => { if (!e.currentTarget.hasAttribute("aria-disabled")) fn(); });
  }
  // F8: Debug, or Continue at a stop; F7: Next line. The terminal lets them through to the page (app.js).
  document.addEventListener("keydown", (e) => {
    if ((e.key !== "F7" && e.key !== "F8") || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();      // a held key's repeats too: they are not Chrome's (F7 asks about caret browsing)
    if (e.repeat || document.querySelector("dialog[open]")) return;      // behind a question or Help: nothing
    if (e.key === "F7") step("n");
    else if (!on()) debug();
    else step("c");
  });
  // Stop and the band's Stop end a running session
  $("stop").addEventListener("click", (e) => { if (on()) { e.stopImmediatePropagation(); stop(); } }, true);

  // ---------- what may not happen while a session is on ----------
  function lock(yes) {
    for (const id of LOCK_IDS) if ($(id)) disable($(id), yes);
    marks();
  }
  const marks = () => { for (const x of document.querySelectorAll("#tabs .tx, #files [data-act]")) disable(x, on()); };
  const redrawn = new MutationObserver(marks);
  redrawn.observe($("tabs"), { childList: true });
  redrawn.observe($("files"), { childList: true, subtree: true });
  const refuse = (e) => { e.preventDefault(); e.stopImmediatePropagation(); app.say(LOCKED, "err"); };
  document.addEventListener("click", (e) => { if (on() && e.target.closest?.(LOCK_CLICK)) refuse(e); }, true);
  document.addEventListener("dblclick", (e) => { if (on() && e.target.closest?.("#tabs")) refuse(e); }, true);
  // the chosen file is let go too, so the same file can be chosen again afterwards
  document.addEventListener("change", (e) => { if (on() && e.target.closest?.("#examples, #open-in")) { e.target.value = ""; refuse(e); } }, true);
  document.addEventListener("mousedown", (e) => { if (on() && e.target.closest?.("#examples")) refuse(e); }, true);
  document.addEventListener("keydown", (e) => {
    if (!on()) return;
    const t = e.target;
    if (t.id === "examples" && e.key !== "Tab") refuse(e);
    else if (t.closest?.('#files [role="treeitem"]') && (e.key === "F2" || e.key === "Delete" || (e.key === "Backspace" && e.metaKey))) refuse(e);
    else if (t.closest?.("#tabs .tab") && e.key === "F2") refuse(e);
  }, true);

  // ---------- drawing ----------
  function reveal(line) {
    const ed = $("ed"), cs = getComputedStyle($("src")), h = parseFloat(cs.lineHeight), y = parseFloat(cs.paddingTop) + (line - 1) * h;
    if (y < ed.scrollTop || y + h > ed.scrollTop + ed.clientHeight) ed.scrollTop = Math.max(0, y - ed.clientHeight / 3);
  }
  function draw() {
    const v = s && viewed();
    panel.render(v && { ...v, at: (v.i ?? 0) - s.history.dropped, count: s.history.length, dropped: s.history.dropped, status: s.status, path: v.stop?.path ?? null,
      name: (f) => toProject(f, s.cwd) ?? f });
    document.body.dataset.dbg = !s ? "" : s.over ? "ended" : "on";
    const b = $("debug"), live = on();
    b.firstChild.textContent = !s ? "Debug" : live ? "Stop debugging" : "Close debugger";
    if (!s) b.setAttribute("aria-keyshortcuts", "F8"); else b.removeAttribute("aria-keyshortcuts");      // F8 is Continue during a session
    disable(b, live && s.stopping);      // Stop is at work. After a failed set-up it acts: it tries again (the status line says so)
    $("dbg-steps").hidden = !s;
    const at = !!(live && s.shown && !s.stopping);
    for (const id of ["dbg-into", "dbg-next", "dbg-cont"]) disable($(id), !at);
    disable($("dbg-out"), !at || s.shown.depth <= 1);
    disable($("dbg-back"), !s?.cur || (s.at ?? s.cur.i) <= s.history.dropped);
    disable($("dbg-fwd"), !s || s.at === null);
    $("dbg-bar").hidden = !live;
    $("dbg-bar").textContent = live ? `DEBUG · ${mask(s.path ?? s.script)}${s.shown ? " line " + s.shown.line : ""}` : "";
    decorate();
  }

  return {
    /** every start of a Linux (the page's first, a switch): the two files into it and the channel. The Linux before is
     *  gone: its Debugger and any set-up for it are dropped; breakpoints belong to the files and stay */
    start(vm) {
      if (begin) { begin(vm); begin = null; return; }      // the first: the set-up started at boot waits for it
      linux = Promise.resolve(vm); dbg = null; setting = null; installed = false; auto = 0;
      setup().catch(() => {});
    },
    on,
    follow,
    /** after a look at ~/project and after a file is written: a file gone loses its breakpoints, a file its lines past its end */
    prune() { if (pruneBps(bps(), app.text)) app.save(); },
    /** Run typed its command: an ended session's panel and look-back go (a refused Run leaves them) */
    ran() { if (s?.over) close(); },
    /** For the distro switch: ends a running session (Stop) and resolves once its end is in, or once wait(Stop) gives
     *  up (the Linux goes anyway); the panel closes. */
    async end(wait = (p) => p) {
      if (on()) await wait(stop());
      if (on()) onEnd({ sess: s.sess, status: null });      // Stop failed: the Linux goes anyway
      close();
    },
    /** for tests/browser.mjs (T.dbg) */
    view() {
      if (!s) return { state: "off", installed };
      const v = viewed(), st = v.stop;
      return { state: v.state, path: st?.path ?? null, line: st?.line ?? 0, cmd: st ? mask(st.cmd) : "", sub: st?.sub ?? 0, status: st?.status ?? null, exit: s.status,
        at: (v.i ?? 0) - s.history.dropped, count: s.history.length, dropped: s.history.dropped, queued: s.queue.length,
        rows: v.rows.map((r) => ({ name: mask(r.name), value: cell(r.value, r.flags), changed: r.changed, local: r.local })), args: v.args,
        where: where(v.stack, (f) => toProject(f, s.cwd) ?? f).join("\n") };
    },
  };
}
