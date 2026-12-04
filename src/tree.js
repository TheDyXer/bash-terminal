// The file tree: ~/project as the last look at the Linux saw it, worked by mouse and by keyboard (the ARIA tree
// pattern). What an action means for the files (open, make, rename, delete) is the page's (on); the tree asks names
// in the row and keeps the keyboard where it was.
import { okPath, MAX_NAME, MAX_DEPTH } from "./project.js";

// ' and ` are left as they are: safe only while every attribute of the tree is double-quoted
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
/** A name as the page shows it: control and format characters (U+202E, U+2028 ...) as U+FFFD. Display only. */
export const shown = (s) => String(s).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "\uFFFD");
const up = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
export const NAME_RULE = "A file name has only English letters, digits and . _ -, and does not start with . or -: backup.sh, names.txt";
export const SLASH_RULE = "A name has no /: New file and New folder make it in the chosen folder";
/** -> "" when the page can keep the path, else the sentence of the rule it breaks */
export function whyNot(path) {
  const parts = path.split("/");
  if (okPath(path)) return "";
  if (parts.some((p) => p.length > MAX_NAME)) return `A name is at most ${MAX_NAME} characters long`;
  if (parts.length > MAX_DEPTH) return `The page keeps folders at most ${MAX_DEPTH} deep: deeper ones only in the terminal`;
  return NAME_RULE;
}
const NOT_KEPT = { size: "not kept: larger than 1 MB", binary: "not kept: not a text file", name: "not kept: this name can only be used in the terminal", full: "not kept: the project is over 5 MB" };

/** root: the panel (#files), holding #new-file, #new-dir and the list with role="tree".
 *  on: { open(path), create(dir, kind) -> path | "", rename(path, to) -> Promise<bool>, remove(path), fold(path, shut), say(text) }
 *  -> { render(entries, { current, grey, closed }), edit(path) }   entries: [{ path, dir }]; current: the open file;
 *  grey: Map path -> why it is not kept ("name" | "size" | "full" | "binary"); closed: [path] of closed folders.
 *  Order: folders before files, then by name; one row per visible item, its depth in aria-level. */
export function createTree(root, on) {
  const list = root.querySelector('[role="tree"]');
  let args = [[], { current: "", grey: new Map(), closed: [] }];
  let chosen = "";      // the item the visitor last went to: New file and New folder act in its folder
  let last = "", order = [], editing = false;
  const rowOf = (p) => [...list.querySelectorAll('[role="treeitem"]')].find((r) => r.dataset.path === p);
  const entry = (p) => args[0].find((e) => e.path === p);

  function build() {
    const [entries, { current, grey, closed }] = args, shut = new Set(closed), under = new Map(), rows = [];
    for (const e of entries) {
      if (!under.has(up(e.path))) under.set(up(e.path), []);
      under.get(up(e.path)).push(e);
    }
    // rails: per level down to this row, "1" where a line of the tree command goes on below it (that item has a next
    // sibling); look A draws them (class gN: the line of level N, style.css)
    const walk = (dir, level, above) => {
      const kids = (under.get(dir) || []).sort((a, b) => b.dir - a.dir || (a.path < b.path ? -1 : 1));
      kids.forEach((e, i) => {
        const rails = above + (i + 1 < kids.length ? "1" : "0");
        rows.push({ e, level, pos: i + 1, size: kids.length, rails });
        if (e.dir && !shut.has(e.path)) walk(e.path, level + 1, rails);
      });
    };
    walk("", 1, "");
    const vis = rows.map((r) => r.e.path);
    // chosen gone (deleted, renamed, inside a folder that closed): its nearest shown folder, else the item now where it was
    if (chosen && !vis.includes(chosen)) {
      let p = up(chosen);
      while (p && !vis.includes(p)) p = up(p);
      chosen = p || vis[Math.min(Math.max(order.indexOf(chosen), 0), vis.length - 1)] || "";
    }
    const stop = chosen || (vis.includes(current) ? current : vis[0]);      // the one tab stop
    order = vis;
    return rows.map(({ e, level, pos, size, rails }) => {
      const why = grey.get(e.path), name = esc(shown(e.path.slice(e.path.lastIndexOf("/") + 1)));
      return `<li role="treeitem" class="row${e.dir ? " dir" : ""}${why ? " grey" : ""} l${Math.min(level, 8)}${[...rails.slice(0, 8)].map((r, k) => (r === "1" ? ` g${k + 1}` : "")).join("")}" data-path="${esc(e.path)}"${why ? ` data-grey="${why}" title="${NOT_KEPT[why]}"` : ""}` +
        ` aria-level="${level}" aria-setsize="${size}" aria-posinset="${pos}" aria-selected="${e.path === chosen}" aria-keyshortcuts="F2 Delete" tabindex="${e.path === stop ? 0 : -1}"` +
        `${e.dir ? ` aria-expanded="${!shut.has(e.path)}"` : ""}${e.path === current ? ' aria-current="true"' : ""}>` +
        `<span class="nm">${name}</span>${why ? `<span class="sr">, ${NOT_KEPT[why]}</span>` : ""}` +
        `<span class="act" data-act="rename" title="Rename (F2)" aria-hidden="true">✎</span><span class="act" data-act="remove" title="Delete (Delete key)" aria-hidden="true">×</span></li>`;
    }).join("");
  }
  /** The list as args says; focus: the tree is to have the keyboard afterwards (it had it, or an edit just ended). */
  function paint(focus) {
    const had = focus || list.contains(document.activeElement), html = build();
    if (html !== last) list.innerHTML = last = html;      // the same tree every two seconds: nothing is touched
    if (had) (list.querySelector('[tabindex="0"]') || root.querySelector("#new-file")).focus();      // the last item gone: the keyboard stays in the panel
  }

  // the visitor goes to an item: it becomes the chosen one and the tab stop, without building the list again
  // (a list built anew under a mouse button would lose the click)
  list.addEventListener("focusin", (e) => {
    const row = e.target.closest('[role="treeitem"]');
    if (!row || row.dataset.path === chosen) return;
    for (const r of list.querySelectorAll('[tabindex="0"], [aria-selected="true"]')) { r.tabIndex = -1; r.setAttribute("aria-selected", "false"); }
    row.tabIndex = 0; row.setAttribute("aria-selected", "true");
    chosen = row.dataset.path;
    last = build();
  });

  function act(what, p) {
    const why = entry(p) && args[1].grey.get(p);
    if (why) return on.say(`${shown(p)} can only be renamed or deleted in the terminal (${NOT_KEPT[why]})`);
    if (what === "rename") return edit(p);
    // the question took the keyboard; a look may have redrawn the row it came from: it comes back to the tree
    Promise.resolve(on.remove(p)).then(() => { if (!document.activeElement || document.activeElement === document.body) paint(true); });
  }
  list.addEventListener("click", (e) => {
    const row = e.target.closest('[role="treeitem"]');
    if (!row || e.target.closest("input")) return;
    const p = row.dataset.path, a = e.target.closest("[data-act]");
    if (a) act(a.dataset.act, p);
    else if (row.classList.contains("dir")) on.fold(p, row.getAttribute("aria-expanded") === "true");
    else on.open(p);
  });
  list.addEventListener("keydown", (e) => {
    const row = e.target;
    if (row.getAttribute?.("role") !== "treeitem" || e.altKey || e.ctrlKey || (e.metaKey && e.key !== "Backspace")) return;      // the name's input has its own keys
    const rows = [...list.querySelectorAll('[role="treeitem"]')], i = rows.indexOf(row), p = row.dataset.path;
    const dir = row.classList.contains("dir"), open = row.getAttribute("aria-expanded") === "true";
    const go = (r) => r?.focus();
    switch (e.key) {
      case "ArrowDown": go(rows[i + 1]); break;
      case "ArrowUp": go(rows[i - 1]); break;
      case "Home": go(rows[0]); break;
      case "End": go(rows[rows.length - 1]); break;
      case "ArrowRight": if (dir && !open) on.fold(p, false); else if (dir && rows[i + 1] && up(rows[i + 1].dataset.path) === p) go(rows[i + 1]); break;
      case "ArrowLeft": if (dir && open) on.fold(p, true); else go(rows.find((r) => r.dataset.path === up(p))); break;
      case "Enter": case " ": if (dir) on.fold(p, open); else on.open(p); break;
      case "F2": act("rename", p); break;
      case "Backspace": if (!e.metaKey) return; act("remove", p); break;      // Cmd+Backspace: a Mac's Delete
      case "Delete": act("remove", p); break;
      default: return;
    }
    e.preventDefault();
  });

  /** The item's name in an input, as the tabs do it. Enter takes it, Escape keeps the old one; leaving the field takes it too. */
  function edit(p) {
    const row = rowOf(p);
    if (!row || editing) return;
    editing = true; chosen = p; last = "";      // the list no longer is what was built: finish builds it anew
    const inp = document.createElement("input");
    inp.className = "rn"; inp.value = p.slice(p.lastIndexOf("/") + 1); inp.spellcheck = false;
    inp.setAttribute("aria-label", `New name for ${p}`);
    row.querySelector(".nm").replaceWith(inp);
    let done = false;
    const finish = async (yes, focus) => {
      if (done) return;
      done = true; inp.readOnly = true;
      const name = inp.value.trim(), to = (up(p) ? up(p) + "/" : "") + name;
      if (yes && name && to !== p) {
        const bad = name.includes("/") ? SLASH_RULE : whyNot(to);
        if (bad) on.say(bad);      // the old name stays, and the row keeps the keyboard
        else if ((await on.rename(p, to)) && chosen === p) chosen = to;
      }
      editing = false;
      paint(focus);      // what came while the name was asked is drawn now
    };
    inp.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); finish(true, true); } else if (e.key === "Escape") { e.preventDefault(); finish(false, true); }
    });
    inp.addEventListener("blur", () => { if (document.hasFocus()) finish(true, false); });      // the window lost focus: a half-typed name waits
    inp.focus(); inp.select();
  }

  // New file / New folder: in the chosen folder, in the folder of the chosen file, or at the top
  const make = (kind) => {
    const e = entry(chosen), p = on.create(!e ? "" : e.dir ? e.path : up(e.path), kind);
    if (p) edit(p);
  };
  root.querySelector("#new-file").addEventListener("click", () => make("file"));
  root.querySelector("#new-dir").addEventListener("click", () => make("dir"));

  return {
    render(entries, opts) { args = [entries, opts]; if (!editing) paint(false); },      // during an edit the input stays; finish draws
    edit,
  };
}
