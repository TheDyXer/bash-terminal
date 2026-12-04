// The rules of the project folder: which files the browser keeps, and what a look at the Linux's folder means.
// Pure functions, so they run under Node in the tests (tests/project.test.mjs).

/** One part of a path: nothing that could be an option, a hidden file or a way out of the folder. */
export const MAX_FILE = 1 << 20, MAX_ALL = 5 << 20, MAX_DEPTH = 8, MAX_NAME = 64;
export const SEG = new RegExp(`^[A-Za-z0-9_][\\w.-]{0,${MAX_NAME - 1}}$`);

/** every part of the path matches SEG, and there are at most MAX_DEPTH parts */
export function okPath(path) {
  const parts = path.split("/");
  return parts.length <= MAX_DEPTH && parts.every((p) => SEG.test(p));
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** no NUL byte, and valid UTF-8 */
export function isText(bytes) {
  if (bytes.includes(0)) return false;
  try { utf8.decode(bytes); return true; } catch { return false; }
}

/** entries: [{ path, dir, size }] -> Map path -> "" (kept) | "name" | "size" | "full".
 *  have: the paths the browser keeps already; notText: paths known not to be text (never kept, so they count nothing).
 *  A file under a "name" folder fails okPath too: the folder's parts are its own. */
export function kept(entries, have = new Set(), notText = new Set()) {
  const out = new Map();
  for (const e of entries) out.set(e.path, !okPath(e.path) ? "name" : !e.dir && e.size > MAX_FILE ? "size" : "");
  // The 5 MB go to what is kept already, then to the newcomers: a download or a clone never pushes out the visitor's
  // files. In each group a cut-off in path order, not a best fit: what is kept never depends on the files after it.
  let all = 0;
  const files = entries.filter((e) => !e.dir && out.get(e.path) === "" && !notText.has(e.path)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const group of [files.filter((f) => have.has(f.path)), files.filter((f) => !have.has(f.path))]) {
    let full = false;
    for (const f of group) {
      full ||= all + f.size > MAX_ALL;
      if (full) out.set(f.path, "full");
      else all += f.size;
    }
  }
  return out;
}

/** What a look at the Linux's folder means.
 *  listing: [{ path, size, mtime }] of the kept files; known: Map path -> { size, mtime, seen }; dirty: Set of paths.
 *  -> { read, gone, clash }. A file written in the second of the last look may change again within that second
 *  without its mtime moving, so it is read once more. A dirty path the page never wrote counts as changed. */
export function compare(listing, known, dirty) {
  const read = [], clash = [], listed = new Set();
  for (const { path, size, mtime } of listing) {
    listed.add(path);
    const k = known.get(path);
    const changed = !k || k.size !== size || k.mtime !== mtime;
    if (dirty.has(path)) { if (changed) clash.push(path); }
    else if (changed || k.mtime >= k.seen - 1) read.push(path);
  }
  const gone = [...known.keys()].filter((p) => !listed.has(p) && !dirty.has(p));
  return { read, gone, clash };
}

/** version 1's saved state (the parsed value of localStorage "bash.v1") -> { files: [{ path, text }], cur: path } or null
 *  All or nothing, as version 1's own loader: it never showed a state with a bad name, and on null bash.v1 stays. */
export function fromV1(saved) {
  const list = saved?.files;
  if (!Array.isArray(list) || !list.length) return null;
  if (!list.every((f) => typeof f?.name === "string" && okPath(f.name) && typeof f.text === "string")) return null;
  const files = list.map((f) => ({ path: f.name, text: f.text }));
  return { files, cur: (Number.isInteger(saved.cur) && files[saved.cur] || files[0]).path };
}
