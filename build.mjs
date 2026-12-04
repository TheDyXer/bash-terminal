// node build.mjs -> dist/site: the whole static site (page, terminal, unkernel's kernel, the disk image of every distro).
// The big files get their version in the path, so the server can mark them "never changes" and a new build
// is a new address; the small page files are always checked for a newer copy.
// The two big ones end in .bin and the scripts in .js: extensions Cloudflare keeps at its edge by default, so they
// reach visitors from Cloudflare and not through the server's own line (.wasm, .erofs and .mjs would need a rule of the zone).
import { cpSync, mkdirSync, rmSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readHeader } from "./image/header.mjs";
import { passed } from "./image/guards.mjs";
import { DEFAULT, DISTROS } from "./src/distros.js";

const root = fileURLToPath(new URL("./", import.meta.url));
const site = root + "dist/site/";
for (const d of DISTROS) if (!existsSync(root + `out/${d.id}.erofs`)) throw new Error(`out/${d.id}.erofs is missing: npm run images ${d.id}`);
const sha = (...parts) => parts.reduce((h, p) => h.update(p), createHash("sha256")).digest("hex");
const versionOf = (name) => JSON.parse(readFileSync(root + `node_modules/${name}/package.json`, "utf8")).version;

rmSync(site, { recursive: true, force: true });
const uk = root + "node_modules/unkernel/", version = versionOf("unkernel");
// every offered distro's image; IMAGES tells the page where each is and what its first start fetches: the bytes
// the go/no-go test measured up to "Ready" for this very image (out/ID.json), so only a tested image is built in
const images = DISTROS.map((d) => {
  const bytes = readFileSync(root + `out/${d.id}.erofs`), hash = sha(bytes);
  let record = null;
  try { record = JSON.parse(readFileSync(root + `out/${d.id}.json`, "utf8")); } catch { /* passed() says so */ }
  return { id: d.id, bytes, file: `img/${d.id}-${hash.slice(0, 12)}.bin`, start: record?.ready, why: passed(readHeader(bytes), record, hash) };
});
const untested = images.filter((i) => i.why);
if (untested.length) throw new Error(`not built, an image has not passed its go/no-go test: ${untested.map((i) => `out/${i.id}.erofs: ${i.why}`).join("; ")}. Run the test of all five: npm run test:distros`);
const IMAGES = Object.fromEntries(images.map((i) => [i.id, { path: "/" + i.file, start: i.start }]));
const ukDir = `vendor/unkernel-${version}/`, kernelFile = ukDir + "kernel.bin";
mkdirSync(site + ukDir + "_chunks", { recursive: true });
mkdirSync(site + "img", { recursive: true });

// The page's own scripts and styles go into b/<id>/, where <id> is a hash of their content: index.html (never
// cached) names the folder, everything inside may be kept for good. So a visitor never runs an old script
// against a new image.
const PAGE = ["fonts.css", "fonts-a.css", "theme.css", "look.js", "style.css", "app.js", "shell.js", "project.js", "store.js", "tree.js", "examples.js", "distros.js", "vm.js", "dump.js", "steps.js", "debugger.js", "debug-hook.sh", "debug-cmd.sh", "inspect.js", "debug-page.js"];
const xt = root + "node_modules/@xterm/";
const noMap = (file) => readFileSync(file, "utf8").replace(/\n\/\/# sourceMappingURL=\S+\s*$/, "\n");      // the maps are not shipped
const VENDOR = { "xterm.js": noMap(xt + "xterm/lib/xterm.mjs"), "xterm-fit.js": noMap(xt + "addon-fit/lib/addon-fit.mjs"), "xterm.css": readFileSync(xt + "xterm/css/xterm.css", "utf8"), "xterm-LICENSE.txt": readFileSync(xt + "xterm/LICENSE", "utf8") };
const buildJs = `// written by build.mjs\nexport const IMAGES = ${JSON.stringify(IMAGES)};\nexport const UNKERNEL = ${JSON.stringify("/" + ukDir + "web.js")};\nexport const KERNEL = ${JSON.stringify("/" + kernelFile)};\nexport const XTERM = "./xterm.js";\nexport const XTERM_FIT = "./xterm-fit.js";\n`;
const FONTS = readdirSync(root + "src/fonts").sort().map((f) => "fonts/" + f);      // the woff2 files and their licences, named by fonts.css
const id = sha(...[...PAGE, ...FONTS].map((f) => readFileSync(root + "src/" + f)), ...Object.values(VENDOR), buildJs).slice(0, 10);
const b = `b/${id}/`;
mkdirSync(site + b, { recursive: true });
for (const f of [...PAGE, ...FONTS]) cpSync(root + "src/" + f, site + b + f);
for (const [name, text] of Object.entries(VENDOR)) writeFileSync(site + b + name, text);
writeFileSync(site + b + "build.js", buildJs);
for (const f of ["icon.svg", "robots.txt"]) cpSync(root + "src/" + f, site + f);
// sw.js at the root: its reach is the folder it sits in. Its image pattern names the distros of DISTROS
const sw = readFileSync(root + "src/sw.js", "utf8");
if (!sw.includes("(@DISTROS@)")) throw new Error("src/sw.js no longer has (@DISTROS@)");
writeFileSync(site + "sw.js", sw.replace("(@DISTROS@)", `(${DISTROS.map((d) => d.id).join("|")})`));

// a page of src/, with the named references pointed into b/<id>/
const page = (file, ...refs) => refs.reduce((html, ref) => {
  if (!html.includes(ref)) throw new Error(`${file} no longer has ${ref}`);
  return html.replace(ref, ref.replace('"', `"/${b}`));
}, readFileSync(root + "src/" + file, "utf8"));
const THEME = ['href="theme.css"', 'src="look.js"'];
writeFileSync(site + "index.html", page("index.html", 'href="fonts.css"', ...THEME, 'href="xterm.css"', 'href="style.css"', 'href="app.js"', 'src="app.js"'));
writeFileSync(site + "licenses.html", page("licenses.html", ...THEME).replaceAll("@UNKERNEL@", version).replaceAll("@UKDIR@", ukDir).replaceAll("@XTERM@", versionOf("@xterm/xterm")).replaceAll("@WISP@", versionOf("@mercuryworkshop/wisp-js")).replaceAll("@B@", b));

// only what the browser entry loads: the SDK, its core chunk and the kernel; and the licence texts that go with them
const sdk = readFileSync(uk + "dist/web.mjs", "utf8"), core = '"./_chunks/core.mjs"';
if (!sdk.includes(core)) throw new Error(`unkernel's web.mjs no longer imports ${core}`);
writeFileSync(site + ukDir + "web.js", sdk.replaceAll(core, '"./_chunks/core.js"'));
cpSync(uk + "dist/_chunks/core.mjs", site + ukDir + "_chunks/core.js");
cpSync(uk + "dist/unkernel.wasm", site + kernelFile);
for (const f of ["LICENSE", "LICENSE-MIT", "THIRD-PARTY.md"]) cpSync(uk + f, site + ukDir + f + (f.endsWith(".md") ? "" : ".txt"));
for (const i of images) writeFileSync(site + i.file, i.bytes);

// image and bytes: the default distro's, in the shape version.json had with one image (a reader of that shape finds them)
const def = images.find((i) => i.id === DEFAULT);
writeFileSync(site + "version.json", JSON.stringify({ built: new Date().toISOString(), page: id, unkernel: version, image: def.file, bytes: def.bytes.length,
  images: Object.fromEntries(images.map((i) => [i.id, i.file])) }) + "\n");
console.log(`dist/site built: page ${b}, unkernel ${version}, ${images.map((i) => `${i.file} ${(i.bytes.length / 1048576).toFixed(1)} MiB`).join(", ")}`);
