// What every example of the Examples list must do on a real bash: tests/shell.test.mjs checks it on the default
// image, tests/gonogo.test.mjs on every distro's image.
import assert from "node:assert/strict";
import { PROJECT } from "../src/shell.js";
import { EXAMPLES } from "../src/examples.js";

export const EXPECT = {
  hello: { file: "script.sh", input: "Anna\n", out: /^Hello, Anna!\nToday is \w+day, and this is Linux on aarch64\.\n$/ },
  loops: { file: "loops.sh", out: /^for: 1\nfor: 2\nfor: 3\nC-style for: 10\nC-style for: 20\nC-style for: 30\n5 \+ 4 \+ 3 \+ 2 \+ 1 = 15\nseq gives 1\nseq gives 2\nseq gives 3\n$/ },
  args: { file: "args.sh", args: ["apple", "two words", "42"], out: /^This script is args\.sh and got 3 argument\(s\)\.\nHello, apple!\nHello, two words!\n  42 is a number, twice it is 84\n$/ },
  arrays: { file: "arrays.sh", out: /^There are 4 fruits, the first is apple\.\n0: APPLE \(5 letters\) starts with a\n1: BANANA \(6 letters\) has 'an' in it\n2: CHERRY \(6 letters\) is something else\n3: DATE \(4 letters\) is something else\nhello bash\nhello\nAnna is 31\nBen is 27\n$/ },
  files: { file: "report.sh", out: /^Lines in people\.txt: 4\n--- sorted by age\nDani,19,Subotica\nBen,27,Budapest\nAnna,31,Szeged\nCsilla,45,Szeged\n--- from Szeged\nAnna\nCsilla\n--- line by line\nAnna \(31\) lives in Szeged\nBen \(27\) lives in Budapest\nCsilla \(45\) lives in Szeged\nDani \(19\) lives in Subotica\nAges added up: 122\n--- a new file\n +1 Budapest\n +1 Subotica\n +2 Szeged\n$/ },
  lib: { file: "main.sh", out: /^\[\d\d:\d\d:\d\d\] a script made of two files\n\[\d\d:\d\d:\d\d\] the sum of 2 and 3 is 5\n$/ },
  // run only where there is a relay: tests/gonogo.test.mjs
  net: { file: "net.sh", out: /^Asking https:\/\/example\.com\/ \.\.\.\nThe server answered 200, and the page has \d+ bytes\.\nIts title:\nExample Domain\n$/ },
};

const said = (r) => `exit ${r.exitCode}, stdout ${JSON.stringify(r.stdout)}, stderr ${JSON.stringify(r.stderr)}`;

/** every example of src/examples.js on this Linux, as tests/shell.test.mjs checked them; throws at the first that does not do what it says */
export async function examplesPass(vm, shell) {
  for (const x of EXAMPLES) {
    await shell.restore(x.files.map((f) => ({ path: f.name, text: f.text })));
    if (x.id === "bug") {      // bash names the first bug before running; with that fixed, the other two show at run time
      const first = await shell.check("bugs.sh");
      assert.equal(first[0]?.line, 9, `bug: bash -n should name line 9, it said ${JSON.stringify(first)}`);
      await shell.write("bugs.sh", x.files[0].text.replace("while [ $count -gt 0 ]\n", "while [ $count -gt 0 ]; do\n"));
      const fixed = await shell.check("bugs.sh");
      assert.deepEqual(fixed, [], `bug: with line 9 fixed, bash -n still said ${JSON.stringify(fixed)}`);
      const r = await vm.exec("bash", ["bugs.sh"], { cwd: PROJECT });
      assert.match(r.stderr, /ambiguous redirect/, `bug: no "ambiguous redirect" at run time: ${said(r)}`);
      assert.match(r.stdout, /count is 1\n[\s\S]*done counting\n7 is more than 10\?!\n$/, `bug: not the run the example describes: ${said(r)}`);
    } else if (x.id === "net") {      // run for real in tests/gonogo.test.mjs (it has the relay); here: bash can read it
      const d = await shell.check("net.sh");
      assert.deepEqual(d, [], `net: bash -n said ${JSON.stringify(d)}`);
    } else {
      const want = EXPECT[x.id];
      assert.ok(want, `no expectation for the example ${x.id}`);
      const r = await vm.exec("bash", [want.file, ...(want.args || [])], { cwd: PROJECT, input: want.input });
      assert.equal(r.exitCode, 0, `${x.id}: ${said(r)}`);
      assert.equal(r.stderr, "", `${x.id}: ${said(r)}`);
      assert.match(r.stdout, want.out, `${x.id}: not what the example says it prints: ${said(r)}`);
    }
  }
}
