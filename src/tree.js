// The file tree: ~/project as the last look at the Linux saw it. A plain list for now; what a click on a file
// means (open it, or say why it cannot be opened) is the page's (on.open).
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const up = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** root: the panel's element. on: { open(path) } (Task 5 adds create, rename, remove).
 *  -> { render(entries, { current, grey }) }   entries: [{ path, dir }]; current: the open file's path;
 *  grey: Map path -> why it is not kept ("name" | "size" | "full" | "binary").
 *  Order: folders before files, then by name; a folder's content under it, indented. */
export function createTree(root, on) {
  let last = "";
  root.addEventListener("click", (e) => {
    const row = e.target.closest("button[data-path]");
    if (row) on.open(row.dataset.path);
  });
  return {
    render(entries, { current, grey }) {
      const under = new Map();      // folder ("" = the top) -> what is in it
      for (const e of entries) {
        if (!under.has(up(e.path))) under.set(up(e.path), []);
        under.get(up(e.path)).push(e);
      }
      // a nested list indents by itself: no style attribute, which the content security policy would refuse
      const list = (dir) => (under.get(dir) || []).sort((a, b) => b.dir - a.dir || (a.path < b.path ? -1 : 1)).map((e) => {
        const name = esc(e.path.slice(dir ? dir.length + 1 : 0)), why = grey.get(e.path), attrs = `data-path="${esc(e.path)}"${why ? ` data-grey="${why}"` : ""}`;
        if (e.dir) return `<li><span class="row dir${why ? " grey" : ""}" ${attrs}>${name}</span><ul>${list(e.path)}</ul></li>`;
        return `<li><button class="row${why ? " grey" : ""}" ${attrs}${e.path === current ? ' aria-current="true"' : ""}>${name}</button></li>`;
      }).join("");
      const html = `<ul>${list("")}</ul>`;
      if (html !== last) root.innerHTML = last = html;      // the same tree every two seconds: the focus stays where it is
    },
  };
}
