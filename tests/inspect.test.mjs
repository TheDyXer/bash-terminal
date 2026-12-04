import { test } from "node:test";
import assert from "node:assert/strict";
import { where, cell } from "../src/inspect.js";

test("where: the top of the script, a function and who called it, a sourced file; names made safe", () => {
  assert.deepEqual(where([]), []);
  assert.deepEqual(where([{ fn: "main", file: "/home/user/project/count.sh", line: 4 }]), ["count.sh · not inside a function"]);
  assert.deepEqual(where([{ fn: "greet", file: "t.sh", line: 4 }, { fn: "main", file: "t.sh", line: 13 }]), ["greet in t.sh", "called from t.sh line 13"]);
  // g in lib4.sh, which main.sh sourced from its line 3
  assert.deepEqual(where([{ fn: "g", file: "lib4.sh", line: 1 }, { fn: "source", file: "lib4.sh", line: 2 }, { fn: "main", file: "main.sh", line: 3 }], (f) => "[" + f + "]"),
    ["g in [lib4.sh]", "called from [lib4.sh] line 2", "sourced from [main.sh] line 3"]);
  assert.deepEqual(where([{ fn: "f\u202eg", file: "a\u202e.sh", line: 1 }]), ["f\ufffdg in a\ufffd.sh"]);
});

test("cell: display's text with control and format characters masked", () => {
  assert.equal(cell("a\u202eb"), '"a\ufffdb"');
  assert.equal(cell("two\nlines\x1b[31m"), '"two\\nlines\ufffd[31m"');
  assert.equal(cell("<img src=x onerror=1>"), '"<img src=x onerror=1>"');
  assert.equal(cell("42"), "42");
  assert.equal(cell([["0", "a"]], "-a"), "(1 element)");
});
