# bash.colombus.fun

Write bash scripts and run them in a real Linux terminal, in the browser. Debian 13 and the real bash run inside the
tab on [unkernel](https://github.com/pithings/unkernel) (the Linux kernel as WebAssembly). The page shows the folder
`~/project` of that Linux as a file tree, an editor for its files, a Run key and a terminal
([xterm.js](https://github.com/xtermjs/xterm.js)). The text files of `~/project` (up to 1 MB each, 5 MB in all) are
kept in the browser, so they are back after a reload; everything else in the Linux lives as long as the tab. Two looks:
the distro's colours (what a visitor gets first) and Tiles (Settings). Sister site of
[cc.colombus.fun](https://cc.colombus.fun/) (C and C++), from which the build and the offline cache come.

Live: https://bash.colombus.fun/ · Source: https://github.com/TheDyXer/bash-terminal

## Work on it

```
npm install --ignore-scripts
npm run get-image        # out/debian.erofs: unkernel's Debian image for the installed version (74 MB, once)
npm run build            # dist/site
npm test                 # Node: the guest side and every example on the real image, and the relay's limits
npm run test:debug       # Node: the debugger on the real image, each fixture against plain bash
npm run test:browser     # headless Chrome on the built site; BASH_URL=https://bash.colombus.fun/ for the live one
node tools/serve.mjs     # http://127.0.0.1:8790/ with the relay on /wisp/
```

## What is where

| File | What |
| --- | --- |
| `src/shell.js` | What the page asks of the Linux: list, read and write `~/project`, `bash -n`, the terminal's shell, Run |
| `src/project.js` | The rules of the folder, pure functions: which files are kept, what changed since the last look |
| `src/store.js` | The browser's copy of `~/project` (IndexedDB; in memory when the browser keeps nothing) |
| `src/tree.js` | The file tree: `~/project` as the last look saw it, by mouse and by keyboard |
| `src/app.js` | The page: the look at `~/project` every two seconds, editor, file tabs, Run and Stop, the terminal, the files drawer on phones |
| `src/look.js` | The look (B, or A "Tiles" from Settings) and whether the screen is a phone's, before the page is drawn |
| `src/theme.css`, `src/style.css` | The colours and fonts of both looks; the arrangement of both looks and of phones |
| `src/fonts.css`, `src/fonts-a.css`, `src/fonts/` | The site's own fonts and their licences; A's are fetched only when A is chosen |
| `src/vm.js` | Boots the kernel in a worker, with the relay as its network |
| `src/debug-cmd.sh`, `src/debug-hook.sh` | The Linux side of the debugger: the `debug` command, and the DEBUG trap bash loads through `BASH_ENV` |
| `src/debugger.js` | The page's channel to them: the events of a session, the replies, reading a stop's variables, Stop |
| `src/dump.js`, `src/steps.js` | The debugger's rules, pure functions: reading `declare -p`, which stop to show, look-back, breakpoints |
| `src/debug-page.js`, `src/inspect.js` | The debugger in the page: Debug and the step keys, the gutter's breakpoints, the panel |
| `src/examples.js` | The Examples list; `tests/shell.test.mjs` runs each one |
| `src/sw.js` | Keeps the downloads (the image in 256 KiB chunks), so a second visit works offline |
| `proxy/server.mjs` | The terminal's internet: a Wisp relay (wisp-js) and its limits. Read its first lines before changing it |
| `build.mjs` | `dist/site`, with versions in the paths of everything that may be cached for good |

## How Run works

What is typed is written into `~/project` as it is typed (and kept in the browser), and every two seconds the page
looks at the folder and takes over what the terminal changed. Run writes what is not written yet and types
`bash NAME` into the visitor's own shell, after checking in `/proc/PID/stat` that the shell has the terminal (no
program is in the foreground). `bash -n` marks the line bash cannot read.

## How Debug works

Debug saves like Run and types `debug NAME` into the terminal. `debug` (written into the Linux by the page at boot)
runs the script with bash and `BASH_ENV` pointing at a hook that sets a DEBUG trap. Before each command the trap
decides whether to stop; at a stop it writes the variables into a file and one line into a named pipe, and waits. A
process of the page reads those lines and writes the answer (step, next line, step out, continue with the
breakpoints, or let go) into a pipe of the stopped process. Everything that comes from the script (names, values,
commands, paths) reaches the page as text, and a file opens in the editor only through `okPath`. The real bash runs
the script, so the output, the exit code and the files are the ones Run gives; `tests/debugger.test.mjs` compares
them for every fixture. Help lists where a script can tell the difference.

## The relay

A browser cannot open TCP connections, so the Linux sends them over one WebSocket to `/wisp/`. The relay runs on the
site's server and is open to every visitor, so it only connects to names (never to an address typed as numbers), never
to private, local or loopback addresses or to the server's own public address, only to ports 80 and 443, with limits
on tabs, connections, new connections per second and bytes per second, and it switches itself off for a while after a
flood of refused connections. Each limit has a test in `tests/proxy.test.mjs`. Without the relay the site works and the
Linux has no internet.

## Not built (on purpose, so far)

Other distros than Debian, an image of our own with nano, man pages and shellcheck preinstalled (today:
`sudo apt install`), a disk that survives a reload (only the text files of `~/project` do), autocomplete, a formatter
(shfmt), colours for here-documents, a project per browser tab (a second tab's changes are not kept).
