// The debugger's panel (#dbg): where the script stopped, the command that runs next, its variables, its arguments,
// the last exit code and who called whom. One page for both looks: the style sheet moves and colours it.
// Everything in a view comes from the visitor's script (names, values, commands, paths): it reaches the page only as
// textContent, with control and format characters masked (shown), never as markup.
import { display } from "./dump.js";
import { shown as mask } from "./tree.js";

const ROWS_MAX = 100;      // elements of one array shown; the rest is counted
const base = (p) => String(p).slice(String(p).lastIndexOf("/") + 1);

/** A value as the panel shows it: display() of dump.js, its control characters masked. */
export const cell = (value, flags = "") => mask(display(value, flags));

/** The Where lines, innermost first. stack: callStack() of dump.js; name(file) -> how a file is named.
 *  -> ["count.sh · not inside a function"] | ["greet in count.sh", "called from count.sh line 13", "sourced from main.sh line 3"] */
export function where(stack, name = base) {
  if (!stack.length) return [];
  const [top] = stack, out = [top.fn === "main" || top.fn === "source" ? `${mask(name(top.file))} · not inside a function` : `${mask(top.fn)} in ${mask(name(top.file))}`];
  for (let i = 1; i < stack.length; i++) out.push(`${stack[i - 1].fn === "source" ? "sourced" : "called"} from ${mask(name(stack[i].file))} line ${stack[i].line}`);
  return out;
}

const HEAD = {
  running: () => "Running…",
  stopped: (v) => `Stopped before line ${v.stop.line}`,
  back: (v) => `Looking back: stop ${v.at + 1} of ${v.count}, before line ${v.stop.line}`,
  ended: (v) => (v.status === null ? "Stopped" : `Ended with exit code ${v.status}`),
};

/** root: #dbg. on: { all(on: boolean) } (the switch "Show all variables").
 *  render(view)  view: null (the panel hides) | {
 *    state: "running" | "stopped" | "back" | "ended", at, count, dropped,          // look-back position: stop at+1 of count
 *    stop, rows: [{ name, flags, value, local, changed }], args: [string], stack: callStack(…), cut, status, path, name }
 *  status: the exit code at the end (null: stopped); stop.status is the $? before the stop's command.
 *  name(file): how a file of the stack is named. */
export function createInspect(root, on) {
  root.innerHTML = `<p id="dbg-hidden" class="say">The terminal is hidden while the window is this low: turn the phone upright (or make the window taller) to see it and to type.</p>
<h3 id="dbg-at" aria-live="polite"></h3><p id="dbg-cmd" class="code"></p><div id="dbg-note" class="say"></div>
<h3>Variables</h3><table id="dbg-vars" aria-label="Variables: name and value"><tbody></tbody></table>
<label class="all"><input type="checkbox" role="switch" id="dbg-all"> Show all variables</label>
<h3>Arguments</h3><p id="dbg-args" class="code"></p>
<h3>Last exit code</h3><p id="dbg-status" class="code"></p>
<h3>Where</h3><p id="dbg-where" class="code"></p>`;
  const $ = (id) => root.querySelector("#" + id), body = $("dbg-vars").tBodies[0];
  $("dbg-all").addEventListener("change", (e) => on.all(e.target.checked));
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const say = (p, main, quiet) => { p.replaceChildren(document.createTextNode(main)); if (quiet) p.append(el("span", " · " + quiet, "say")); };
  const row = (name, value, cls) => { const tr = el("tr", undefined, cls); tr.append(name, el("td", value)); return tr; };
  const head = (text) => Object.assign(el("th", text), { scope: "row" });      // a name heads its row: said with the value

  function render(v) {
    root.hidden = !v;
    if (!v) return;
    root.dataset.state = v.state;
    const s = v.stop;
    $("dbg-at").textContent = HEAD[v.state](v);      // stopped and back always have their stop
    $("dbg-cmd").textContent = s ? mask(s.cmd) : "";
    const notes = [];
    if (s?.sub > 0) notes.push("This part runs in a copy of the shell: variables set here are gone when it ends.");
    if (v.cut) notes.push("Some variables could not be read: they are not shown.");
    if (v.state === "back" && v.dropped > 0) notes.push("Earlier stops are no longer kept.");
    $("dbg-note").replaceChildren(...notes.map((t) => el("p", t)));
    const trs = [];
    for (const r of v.rows) {
      const name = head(mask(r.name));
      if (r.local) name.append(el("span", " local", "say"));
      if (r.changed) name.append(el("span", ", changed", "sr"));
      trs.push(row(name, cell(r.value, r.flags), r.changed ? "new" : ""));
      if (!Array.isArray(r.value)) continue;
      for (const [k, x] of r.value.slice(0, ROWS_MAX)) trs.push(row(head(`[${mask(k)}]`), cell(x), "el"));
      // a row without a name: plain cells (a header cell would be read out as an empty header)
      if (r.value.length > ROWS_MAX) trs.push(row(el("td"), `… ${r.value.length - ROWS_MAX} more`, "el"));
    }
    if (!trs.length && s) {      // one cell over both columns: the message starts at the table's left edge
      const tr = el("tr", undefined, "el");
      tr.append(Object.assign(el("td", "none of the script's own yet"), { colSpan: 2 }));
      trs.push(tr);
    }
    body.replaceChildren(...trs);
    $("dbg-args").replaceChildren(...v.args.map((a, i) => el("span", `$${i + 1} ${cell(a)}`)));
    if (s && !v.args.length) $("dbg-args").textContent = "none";
    if (s) say($("dbg-status"), String(s.status), s.status === 0 ? "the command before this one worked" : "the command before this one failed");
    else $("dbg-status").textContent = "";
    $("dbg-where").replaceChildren(...where(v.stack, v.name).map((t) => el("span", t)));
  }
  return { render };
}
