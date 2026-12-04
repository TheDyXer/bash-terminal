// The go/no-go of each distro's image: a distro is offered only while its test passes. npm run test:distros
// (DISTRO=alpine runs one). Needs out/ID.erofs (npm run images ID) and the internet: the guest boots from the image
// served over HTTP as the page fetches it, and through the repo's own relay it fetches https://example.com/ and
// installs one package from its distro's mirrors. A run takes the earlier pass out of out/ID.json first; a distro
// that passes gets the bytes its first start fetched ("ready") and the image's SHA-256 there, which build.mjs needs.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createKernel, wispBackend } from "unkernel";
import { createRelay } from "../proxy/server.mjs";
import { readHeader } from "../image/header.mjs";
import { PROJECT, Shell } from "../src/shell.js";
import { ABOUT, DISTROS, idOf } from "../src/distros.js";
import { EXAMPLES } from "../src/examples.js";
import { EXPECT, examplesPass } from "./expect.mjs";

const MiB = 1048576, mib = (n) => (n / MiB).toFixed(1);
const ORIGIN = "http://gonogo.local";
const AFTER_PROMPT = 0;      // image requests the page's first steps may make after the prompt
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (server) => new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server.address().port)));
const plain = (s) => s.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
after(() => { setTimeout(() => process.exit(0), 200).unref(); });      // the kernel's worker threads keep Node alive otherwise

test("idOf: os-release's ID, archarm is arch, anything else null", () => {
  assert.equal(idOf('PRETTY_NAME="Debian GNU/Linux 13 (trixie)"\nNAME="Debian GNU/Linux"\nID=debian\n'), "debian");
  assert.equal(idOf('NAME="Fedora Linux"\nID=fedora\nVERSION_ID=45\n'), "fedora");
  assert.equal(idOf('NAME="Arch Linux ARM"\nID="archarm"\nID_LIKE=arch\n'), "arch");
  assert.equal(idOf("ID_LIKE=debian\nID=ubuntu\n"), "ubuntu");
  assert.equal(idOf("ID=gentoo\n"), null);
  assert.equal(idOf("ID_LIKE=alpine\n"), null);
  assert.equal(idOf(""), null);
});

// a typo would otherwise test nothing and pass
if (process.env.DISTRO && !DISTROS.some((d) => d.id === process.env.DISTRO)) throw new Error(`DISTRO=${process.env.DISTRO} is not in src/distros.js (it has: ${DISTROS.map((d) => d.id).join(", ")})`);
for (const d of DISTROS.filter((d) => !process.env.DISTRO || d.id === process.env.DISTRO)) {
  test(`${d.id}: go/no-go`, { timeout: 600000 }, async (t) => {
    const file = fileURLToPath(new URL(`../out/${d.id}.erofs`, import.meta.url)), json = fileURLToPath(new URL(`../out/${d.id}.json`, import.meta.url));
    assert.ok(existsSync(file), `out/${d.id}.erofs is missing: npm run images ${d.id}`);
    // the pass of an earlier run goes first: a run that fails or is cut off leaves none (build.mjs refuses the image)
    let record = null;
    try { record = JSON.parse(readFileSync(json, "utf8")); } catch { /* none: build.mjs refuses it as it is */ }
    if (record) { delete record.ready; delete record.sha256; writeFileSync(json, JSON.stringify(record, null, 2) + "\n"); }

    // the image, as the site serves it: Range answers, every byte sent counted
    const fd = openSync(file, "r"), size = fstatSync(fd).size;
    let bytes = 0, requests = 0;
    const sent = () => bytes;
    const files = http.createServer((req, res) => {
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
      const a = m ? +m[1] : 0, b = m && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      const buf = Buffer.alloc(b - a + 1);
      readSync(fd, buf, 0, buf.length, a);
      bytes += buf.length; requests++;
      res.writeHead(m ? 206 : 200, { "content-length": buf.length, "accept-ranges": "bytes", etag: '"x"', ...(m ? { "content-range": `bytes ${a}-${b}/${size}` } : {}) });
      res.end(buf);
    });
    // the site's relay with its own limits; its log is kept for the messages below
    const relayLog = [], r = createRelay({ origins: [ORIGIN], log: (l) => relayLog.push(l) });
    const relay = http.createServer(r.request);
    relay.on("upgrade", r.upgrade);
    const fport = await listen(files), rport = await listen(relay);
    const refused = () => relayLog.filter((l) => / (REFUSED|OFF) /.test(l)).slice(-5).join("\n") || "(the relay refused nothing)";

    const run = (c) => vm.exec("sh", ["-c", c]);
    const sh = async (c) => (await run(c)).stdout;
    const said = (x) => `exit ${x.exitCode}, stdout ${JSON.stringify(x.stdout)}, stderr ${JSON.stringify(x.stderr.slice(-500))}`;
    const expect = async (c, want, what) => {
      const x = await run(c);
      assert.equal(x.stdout, want, `${d.id}: ${what}. \`${c}\` gave ${said(x)}; expected stdout ${JSON.stringify(want)}`);
    };

    // this test's own screen: a guest of the distro before that did not stop cannot write into it
    let seen = "";
    const screen = () => seen;
    const until = async (what, ms) => {
      for (const end = Date.now() + ms; !what(); await sleep(50)) if (Date.now() > end) throw new Error(`timed out after ${ms} ms; the terminal showed:\n${plain(seen).slice(-800)}`);
    };
    let vm;
    const t0 = Date.now();
    try {
      vm = await createKernel({ distro: `http://127.0.0.1:${fport}/${d.id}.erofs`, memoryMiB: 512, net: wispBackend(`ws://127.0.0.1:${rport}/wisp/`, { headers: { Origin: ORIGIN } }) });
      // the login shell's prompt, as the page opens it
      const shell = new Shell(vm), pty = await shell.open(100, 30), dec = new TextDecoder();
      pty.output.pipeTo(new WritableStream({ write: (b) => { seen += dec.decode(b, { stream: true }); } })).catch(() => {});
      await until(() => plain(screen()).trimEnd().endsWith("⇒"), Math.max(0, 60000 - (Date.now() - t0))).catch((e) => { throw new Error(`${d.id}: no prompt within 60 s of the start: ${e.message}`); });
      const promptMs = Date.now() - t0, boot = sent(), bootRequests = requests;
      // what a first visit does next, up to "Ready" (src/app.js boot): ABOUT, the welcome example put into ~/project,
      // a look, a read, bash -n. The build's boot set holds their files, so they cost no request of their own.
      const about = await vm.exec("bash", ["-c", ABOUT]);
      assert.ok(about.exitCode === 0 && /^5\.\d+\.\d+\nMemTotal: +\d+ kB\n/.test(about.stdout), `${d.id}: the page's ABOUT line gave ${said(about)}`);
      const welcome = EXAMPLES[0].files.map((f) => ({ path: f.name, text: f.text }));
      await shell.restore(welcome);
      assert.ok((await shell.list()).entries.some((e) => e.path === welcome[0].path), `${d.id}: the welcome example is not in ~/project after restore`);
      assert.equal(new TextDecoder().decode(await shell.read(welcome[0].path)), welcome[0].text);
      assert.deepEqual(await shell.check(welcome[0].path), []);
      const readyMs = Date.now() - t0, ready = sent(), afterKiB = ((ready - boot) / 1024).toFixed(0), afterRequests = requests - bootRequests;
      // the last line as the terminal shows it: after a \r (readline redraws the prompt) the text overwrites what was there
      const lastLine = (s) => plain(s).trimEnd().split("\n").pop().split("\r").reduce((s, part) => part + s.slice(part.length), "").trimEnd();
      const last = lastLine(screen());
      assert.equal(last, "~/project ⇒", `${d.id}: the prompt is not unkernel's "~/project ⇒" (kw-prompt.sh); its last line is ${JSON.stringify(last)}`);
      // a nested bash (interactive, not a login shell) typed into the terminal shows the same prompt; then back
      const prompted = (at) => () => /[⇒$#]$/.test(plain(seen.slice(at)).trimEnd());
      // $SHLVL, typed: one higher in the nested bash, or the prompt seen there is the login shell's (a bash that died)
      const level = async (where) => {
        const at = seen.length, lvl = () => /[\r\n]lvl=(\d+)[\r\n]/.exec(plain(seen.slice(at)));
        await pty.write("echo lvl=$SHLVL\n");
        await until(() => lvl() && prompted(at)(), 20000).catch((e) => { throw new Error(`${d.id}: \`echo $SHLVL\` in the ${where} never finished: ${e.message}`); });
        return +lvl()[1];
      };
      const login = await level("login shell"), nest = seen.length;
      await pty.write("bash\n");
      await until(prompted(nest), 20000).catch((e) => { throw new Error(`${d.id}: a nested \`bash\` typed into the terminal showed no prompt: ${e.message}`); });
      assert.equal(lastLine(seen.slice(nest)), "~/project ⇒", `${d.id}: a nested \`bash\` does not show "~/project ⇒"; its last line is ${JSON.stringify(lastLine(seen.slice(nest)))}`);
      const nested = await level("nested bash");
      assert.equal(nested, login + 1, `${d.id}: $SHLVL is ${nested} in the nested \`bash\` and ${login} in the login shell: the nested bash did not run`);
      const back = seen.length;
      await pty.write("exit\n");
      await until(prompted(back), 20000).catch((e) => { throw new Error(`${d.id}: \`exit\` from the nested bash gave no prompt: ${e.message}`); });
      // the home is the image's, not what the build's own sudo left there (before the visitor's first sudo)
      await expect('[ -e "$HOME/.sudo_as_admin_successful" ] || echo ok', "ok\n", "the build left ~/.sudo_as_admin_successful in the image");
      // sudo as a visitor meets it: typed into the terminal's bash
      const mark = seen.length;
      await pty.write("sudo -n true; echo rc=$?\n");
      await until(() => /[\r\n]rc=\d+/.test(plain(seen.slice(mark))), 20000).catch((e) => { throw new Error(`${d.id}: \`sudo -n true\` typed into the terminal never finished: ${e.message}`); });
      const rc = /[\r\n]rc=(\d+)/.exec(plain(seen.slice(mark)))[1];
      assert.equal(rc, "0", `${d.id}: \`sudo -n true\` typed into the terminal gave rc=${rc}; the terminal showed:\n${plain(seen.slice(mark))}`);
      // an image of 16 MiB or less is fetched whole; the SDK's first request (256 KiB, for the header) comes on top,
      // since its prefetch starts at byte 0 again. A larger one: 12 MiB, that request included.
      // Counted up to "Ready", the page's first steps included.
      const most = size <= 16 * MiB ? size + 256 * 1024 : 12 * MiB;
      assert.ok(ready <= most, `${d.id}: the boot and the page's first steps fetched ${ready} bytes (${mib(ready)} MiB) of ${size}; at most ${most} may be. Check the prefetch in the image's header (out/${d.id}.json) and the boot set the build put first`);
      assert.ok(afterRequests <= AFTER_PROMPT, `${d.id}: the page's first steps after the prompt made ${afterRequests} requests for the image (${afterKiB} KiB), more than ${AFTER_PROMPT}: their files are not in the boot set (image/build.mjs, PAGE)`);

      await expect("uname -m", "aarch64\n", "not an arm64 Linux");
      const os = await sh("cat /etc/os-release");
      assert.equal(idOf(os), d.id, `${d.id}: /etc/os-release names another distro (or none we know): ${JSON.stringify(os.slice(0, 300))}`);
      await expect('id -un; id -u; echo "$HOME"', "user\n1000\n/home/user\n", "commands must run as the account user, uid 1000, home /home/user");
      await expect("sudo -n id -u", "0\n", "sudo -n does not make the user root without a password");
      // one name at a time: dash's command -v with several names looks only at the first
      await expect("for p in bash tree curl diff cmp hostname ps less which su; do command -v $p >/dev/null || echo no $p; done; echo ok", "ok\n", "a program every image must have is missing");
      const tree = await run("tree --version");
      assert.ok(tree.exitCode === 0 && /^tree v\d/.test(tree.stdout), `${d.id}: tree does not run: \`tree --version\` gave ${said(tree)}`);
      const bash = await sh('bash -c "echo \\${BASH_VERSINFO[0]}"');
      assert.ok(+bash >= 5, `${d.id}: bash must be 5 or newer, its major version is ${JSON.stringify(bash)}`);
      await examplesPass(vm, shell).catch((e) => { throw new Error(`${d.id}: an example does not do what it says: ${e.message}`, { cause: e }); });
      await expect("curl -s -o /dev/null -w '%{http_code}' https://example.com/", "200", `https://example.com/ through the relay is not 200 (relay: ${refused()})`);
      // the net example, which tests/shell.test.mjs can only syntax-check (it has no relay), run for real
      await shell.restore(EXAMPLES.find((x) => x.id === "net").files.map((f) => ({ path: f.name, text: f.text })));
      const net = await vm.exec("bash", [EXPECT.net.file], { cwd: PROJECT });
      assert.ok(net.exitCode === 0 && net.stderr === "" && EXPECT.net.out.test(net.stdout), `${d.id}: the net example through the relay is not what it says it prints: ${said(net)} (relay: ${refused()})`);

      // an image that already has the program would pass without installing anything
      assert.equal(await sh(`command -v ${d.probe} || true`), "", `${d.id}: the image already has ${d.probe}, so \`${d.install}\` proves nothing`);
      const began = Date.now();
      // in braces: an install line of two commands (Ubuntu's `apt update && apt install`) goes to the log as a whole
      const code = await sh(`{ ${d.install}; } >/tmp/install.log 2>&1; echo $?`), installMs = Date.now() - began;
      assert.equal(code, "0\n", `${d.id}: \`${d.install}\` failed (exit ${code.trim()}) after ${installMs} ms; the end of its output:\n${await sh("tail -5 /tmp/install.log")}\nrelay: ${refused()}`);
      assert.ok(installMs < 240000, `${d.id}: \`${d.install}\` took ${installMs} ms, more than 240 s`);
      const probe = await sh(`command -v ${d.probe}`);
      assert.match(probe, new RegExp(`/${d.probe}\\n$`), `${d.id}: \`${d.install}\` said 0, but \`command -v ${d.probe}\` gave ${JSON.stringify(probe)}`);

      // the pass, with what a first visit fetched up to "Ready" (build.mjs gives it to the page: "N MB the first time")
      // and the SHA-256 of the bytes that passed, so build.mjs takes no other image
      const head = Buffer.alloc(128);
      readSync(fd, head, 0, 128, 0);
      assert.equal(record?.image, readHeader(head)?.id, `${d.id}: out/${d.id}.json is not the record of out/${d.id}.erofs`);
      // through the file opened at the start, so the hash is of the bytes the test served even if the file was replaced meanwhile
      const all = Buffer.alloc(size), got = readSync(fd, all, 0, size, 0);
      assert.equal(got, size, `${d.id}: reading out/${d.id}.erofs for its hash gave ${got} of its ${size} bytes (a short read): no pass is written`);
      const sha256 = createHash("sha256").update(all).digest("hex");
      // node:test cancels a test on its time limit but lets its body run on: a cancelled run writes no pass
      assert.ok(!t.signal.aborted, `${d.id}: the test was cancelled on its time limit (600 s): no pass is written`);
      writeFileSync(json, JSON.stringify({ ...record, ready, sha256 }, null, 2) + "\n");
      // the README's table comes from these lines
      console.log(`${d.id}: image ${mib(size)} MiB, boot fetch ${mib(boot)} MiB, ${promptMs} ms to the prompt, ${afterKiB} KiB after the prompt in ${afterRequests} requests, ${readyMs} ms to ready, install ${installMs} ms`);
    } finally {
      if (vm) { vm.write("poweroff\n"); await Promise.race([vm.exited, sleep(10000)]); }
      for (const s of [files, relay]) { s.closeAllConnections(); s.close(); }
      closeSync(fd);
    }
  });
}
