// node build.mjs -> dist/site: the whole static site (page, terminal, unkernel's kernel, the disk image).
// The big files get their version in the path, so the server can mark them "never changes" and a new build
// is a new address; the small page files are always checked for a newer copy.
// The two big ones end in .bin and the scripts in .js: extensions Cloudflare keeps at its edge by default, so they
// reach visitors from Cloudflare and not through the server's own line (.wasm, .erofs and .mjs would need a rule of the zone).
import { cpSync, mkdirSync, rmSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("./", import.meta.url));
const site = root + "dist/site/";
if (!existsSync(root + "out/debian.erofs")) throw new Error("out/debian.erofs is missing: run `npm run get-image`");
const sha = (...parts) => parts.reduce((h, p) => h.update(p), createHash("sha256")).digest("hex");
const versionOf = (name) => JSON.parse(readFileSync(root + `node_modules/${name}/package.json`, "utf8")).version;

rmSync(site, { recursive: true, force: true });
const uk = root + "node_modules/unkernel/", version = versionOf("unkernel");
const image = readFileSync(root + "out/debian.erofs");
const ukDir = `vendor/unkernel-${version}/`, imgFile = `img/debian-${sha(image).slice(0, 12)}.bin`, kernelFile = ukDir + "kernel.bin";
mkdirSync(site + ukDir + "_chunks", { recursive: true });
mkdirSync(site + "img", { recursive: true });

// The page's own scripts and styles go into b/<id>/, where <id> is a hash of their content: index.html (never
// cached) names the folder, everything inside may be kept for good. So a visitor never runs an old script
// against a new image.
const PAGE = ["fonts.css", "fonts-a.css", "theme.css", "look.js", "style.css", "app.js", "shell.js", "project.js", "store.js", "tree.js", "examples.js", "vm.js", "dump.js", "steps.js", "debugger.js", "debug-hook.sh", "debug-cmd.sh", "inspect.js", "debug-page.js"];
const xt = root + "node_modules/@xterm/";
const noMap = (file) => readFileSync(file, "utf8").replace(/\n\/\/# sourceMappingURL=\S+\s*$/, "\n");      // the maps are not shipped
const VENDOR = { "xterm.js": noMap(xt + "xterm/lib/xterm.mjs"), "xterm-fit.js": noMap(xt + "addon-fit/lib/addon-fit.mjs"), "xterm.css": readFileSync(xt + "xterm/css/xterm.css", "utf8"), "xterm-LICENSE.txt": readFileSync(xt + "xterm/LICENSE", "utf8") };
const buildJs = `// written by build.mjs\nexport const IMAGE = ${JSON.stringify("/" + imgFile)};\nexport const UNKERNEL = ${JSON.stringify("/" + ukDir + "web.js")};\nexport const KERNEL = ${JSON.stringify("/" + kernelFile)};\nexport const XTERM = "./xterm.js";\nexport const XTERM_FIT = "./xterm-fit.js";\n`;
const FONTS = readdirSync(root + "src/fonts").sort().map((f) => "fonts/" + f);      // the woff2 files and their licences, named by fonts.css
const id = sha(...[...PAGE, ...FONTS].map((f) => readFileSync(root + "src/" + f)), ...Object.values(VENDOR), buildJs).slice(0, 10);
const b = `b/${id}/`;
mkdirSync(site + b, { recursive: true });
for (const f of [...PAGE, ...FONTS]) cpSync(root + "src/" + f, site + b + f);
for (const [name, text] of Object.entries(VENDOR)) writeFileSync(site + b + name, text);
writeFileSync(site + b + "build.js", buildJs);
for (const f of ["icon.svg", "robots.txt", "sw.js"]) cpSync(root + "src/" + f, site + f);      // sw.js at the root: its reach is the folder it sits in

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
writeFileSync(site + imgFile, image);

writeFileSync(site + "version.json", JSON.stringify({ built: new Date().toISOString(), page: id, unkernel: version, image: imgFile, bytes: image.length }) + "\n");
console.log(`dist/site built: page ${b}, unkernel ${version}, ${imgFile} ${(image.length / 1048576).toFixed(1)} MiB`);
